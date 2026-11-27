"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { getSupabase } from "@/lib/supabase";

type Message = { id: string; match_id?: string; room_id?: string; sender_id: string; body: string; created_at: string };
type Match = { id: string; user_a: string; user_b: string; status: string };
type Room = { room_id: string; room_code: string; room_name: string };
type Presence = { user_id: string; anon_name: string; last_seen: string };
type VoiceSignal = { id: string; chat_key: string; sender_id: string; target_id: string; signal_type: string; payload: any };

export default function Home() {
  const [userId, setUserId] = useState("");
  const [mode, setMode] = useState<"random" | "private">("random");
  const [match, setMatch] = useState<Match | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("Ready when you are.");
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [roomName, setRoomName] = useState("");
  const [roomPassword, setRoomPassword] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [joinPassword, setJoinPassword] = useState("");
  const [presenceList, setPresenceList] = useState<Presence[]>([]);
  const [displayName, setDisplayName] = useState("");
  const [nameDraft, setNameDraft] = useState("");
  const [nameStatus, setNameStatus] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const [recording, setRecording] = useState(false);
  const [voiceUrls, setVoiceUrls] = useState<Record<string, string>>({});
  const [callState, setCallState] = useState<"idle" | "calling" | "ringing" | "connected">("idle");
  const [incomingOffer, setIncomingOffer] = useState<VoiceSignal | null>(null);
  const [callPeerName, setCallPeerName] = useState("");
  const supabase = getSupabase();

  useEffect(() => {
    let alive = true;
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      let id = session?.user.id;
      if (!id) {
        const { data, error } = await supabase.auth.signInAnonymously();
        if (error) { setStatus("Could not start an anonymous session. Check Supabase setup."); return; }
        id = data.user?.id;
      }
      if (alive && id) setUserId(id);
    })();
    return () => { alive = false; };
  }, [supabase]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  // Load the saved display name for this anonymous account.
  useEffect(() => {
    if (!userId) return;
    let active = true;
    (async () => {
      const { data } = await supabase.from("user_presence").select("anon_name").eq("user_id", userId).maybeSingle();
      const savedName = data?.anon_name || `Guest-${userId.slice(0, 4).toUpperCase()}`;
      if (active) { setDisplayName(savedName); setNameDraft(savedName); }
    })();
    return () => { active = false; };
  }, [userId, supabase]);

  // Save the chosen name and refresh the public presence list every 30 seconds.
  useEffect(() => {
    if (!userId || !displayName) return;
    let active = true;
    const updatePresence = async () => {
      await supabase.from("user_presence").upsert({
        user_id: userId, anon_name: displayName, last_seen: new Date().toISOString()
      }, { onConflict: "user_id" });
      const { data } = await supabase.from("user_presence")
        .select("user_id, anon_name, last_seen")
        .order("last_seen", { ascending: false })
        .limit(30);
      if (active && data) setPresenceList(data as Presence[]);
    };
    void updatePresence();
    const timer = window.setInterval(() => { void updatePresence(); }, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, [userId, displayName, supabase]);

  async function saveDisplayName(e: FormEvent) {
    e.preventDefault();
    const clean = nameDraft.trim().replace(/\s+/g, " ");
    if (!clean || clean.length > 24) {
      setNameStatus("Name must be 1–24 characters.");
      return;
    }
    if (!userId) {
      setNameStatus("Please wait: your anonymous session is still starting.");
      return;
    }

    setNameStatus("Saving name…");
    const { error } = await supabase.from("user_presence").upsert({
      user_id: userId,
      anon_name: clean,
      last_seen: new Date().toISOString(),
    }, { onConflict: "user_id" });

    if (error) {
      console.error("Could not save chat name:", error);
      setNameStatus(`Could not save name: ${error.message}. Check that supabase/schema.sql was run.`);
      return;
    }

    setDisplayName(clean);
    setNameDraft(clean);
    setNameStatus("Name saved successfully!");
    const { data } = await supabase
      .from("user_presence")
      .select("user_id, anon_name, last_seen")
      .order("last_seen", { ascending: false })
      .limit(30);
    if (data) setPresenceList(data as Presence[]);
  }


  useEffect(() => {
    if (!match) return;
    const channel = supabase.channel(`match-${match.id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `match_id=eq.${match.id}` },
        (payload) => {
          const incoming = payload.new as Message;
          setMessages((prev) => prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]);
        }).subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [match?.id, supabase]);

  useEffect(() => {
    if (!room) return;
    const channel = supabase.channel(`private-room-${room.room_id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "room_messages", filter: `room_id=eq.${room.room_id}` },
        (payload) => {
          const incoming = payload.new as Message;
          setMessages((prev) => prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]);
        }).subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [room?.room_id, supabase]);

  const chatKey = match ? `match:${match.id}` : room ? `room:${room.room_id}` : "";

  function closeVoiceCall() {
    peerRef.current?.close();
    peerRef.current = null;
    pendingIceRef.current = [];
    localStreamRef.current?.getTracks().forEach(track => track.stop());
    localStreamRef.current = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
    setCallState("idle");
    setIncomingOffer(null);
    setCallPeerName("");
  }

  async function getVoiceTargets() {
    if (match) return [match.user_a === userId ? match.user_b : match.user_a];
    if (room) {
      const { data } = await supabase.from("private_room_members").select("user_id").eq("room_id", room.room_id).neq("user_id", userId).limit(1);
      return (data || []).map((row: any) => row.user_id as string);
    }
    return [];
  }

  async function sendVoiceSignal(targetId: string, signalType: string, payload: any = {}) {
    if (!chatKey || !userId) return;
    const { error } = await supabase.from("voice_signals").insert({
      chat_key: chatKey, sender_id: userId, target_id: targetId, signal_type: signalType, payload
    });
    if (error) setStatus(`Voice connection error: ${error.message}`);
  }

  async function makePeerConnection(targetId: string) {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    peerRef.current = pc;
    pc.onicecandidate = event => { if (event.candidate) void sendVoiceSignal(targetId, "ice", event.candidate.toJSON()); };
    pc.ontrack = event => { if (remoteAudioRef.current) remoteAudioRef.current.srcObject = event.streams[0]; };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") setCallState("connected");
      if (["failed", "disconnected", "closed"].includes(pc.connectionState)) closeVoiceCall();
    };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    localStreamRef.current = stream;
    stream.getTracks().forEach(track => pc.addTrack(track, stream));
    return pc;
  }

  async function startVoiceCall() {
    if (!chatKey || callState !== "idle") return;
    try {
      const targets = await getVoiceTargets();
      const target = targets[0];
      if (!target) { setStatus("No other room member is available for a call."); return; }
      const person = presenceList.find(p => p.user_id === target);
      setCallPeerName(person?.anon_name || "CHAT MEMBER");
      setCallState("calling");
      const pc = await makePeerConnection(target);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendVoiceSignal(target, "offer", offer);
      setStatus("Calling… keep this chat open.");
    } catch (error) {
      closeVoiceCall();
      setStatus(error instanceof Error ? error.message : "Microphone access failed. Allow microphone permission.");
    }
  }

  async function acceptVoiceCall() {
    if (!incomingOffer) return;
    try {
      const offerSignal = incomingOffer;
      const pc = await makePeerConnection(offerSignal.sender_id);
      await pc.setRemoteDescription(new RTCSessionDescription(offerSignal.payload));
      for (const candidate of pendingIceRef.current.splice(0)) {
        try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch { /* stale ICE candidate */ }
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await sendVoiceSignal(offerSignal.sender_id, "answer", answer);
      setCallPeerName(presenceList.find(p => p.user_id === offerSignal.sender_id)?.anon_name || "CHAT MEMBER");
      setIncomingOffer(null);
      setCallState("connected");
    } catch (error) {
      closeVoiceCall();
      setStatus(error instanceof Error ? error.message : "Could not accept the call.");
    }
  }

  async function hangUp() {
    const targets = await getVoiceTargets();
    if (targets[0]) await sendVoiceSignal(targets[0], "hangup", {});
    closeVoiceCall();
  }

  async function startRecording() {
    if (!chatKey || recording) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recorderRef.current = recorder;
      recordedChunksRef.current = [];
      recorder.ondataavailable = event => { if (event.data.size) recordedChunksRef.current.push(event.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach(track => track.stop());
        const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        if (!blob.size) return;
        if (blob.size > 8 * 1024 * 1024) { setStatus("Voice message is too large (8 MB max)."); return; }
        const conversationId = chatKey.split(":")[1];
        const extension = blob.type.includes("mp4") ? "mp4" : blob.type.includes("ogg") ? "ogg" : "webm";
        const path = `${conversationId}/${userId}-${Date.now()}.${extension}`;
        const contentType = blob.type.split(";")[0] || "audio/webm";
        const { error: uploadError } = await supabase.storage.from("voice-messages").upload(path, blob, { contentType, upsert: false });
        if (uploadError) { setStatus(`Voice upload failed: ${uploadError.message}`); return; }
        const body = `__VOICE__:${path}`;
        const query = room
          ? supabase.from("room_messages").insert({ room_id: room.room_id, sender_id: userId, body })
          : supabase.from("messages").insert({ match_id: match!.id, sender_id: userId, body });
        const { error } = await query;
        if (error) setStatus("Voice message could not be sent.");
      };
      recorder.start();
      setRecording(true);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Allow microphone access to record a voice message.");
    }
  }

  function stopRecording() {
    if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
    setRecording(false);
  }

  // Resolve private voice-message files into short-lived playback URLs.
  useEffect(() => {
    const pending = messages.filter(m => m.body.startsWith("__VOICE__:") && !voiceUrls[m.id]);
    if (!pending.length) return;
    let active = true;
    (async () => {
      const entries = await Promise.all(pending.map(async m => {
        const path = m.body.slice("__VOICE__:".length);
        const { data } = await supabase.storage.from("voice-messages").createSignedUrl(path, 60 * 60);
        return data?.signedUrl ? [m.id, data.signedUrl] as const : null;
      }));
      if (active) setVoiceUrls(prev => ({ ...prev, ...Object.fromEntries(entries.filter(Boolean) as [string, string][]) }));
    })();
    return () => { active = false; };
  }, [messages, voiceUrls, supabase]);

  // Listen for WebRTC call setup, answers, and ICE candidates addressed to this user.
  useEffect(() => {
    if (!chatKey || !userId) return;
    const channel = supabase.channel(`voice-${chatKey}-${userId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "voice_signals", filter: `target_id=eq.${userId}` }, async payload => {
        const signal = payload.new as VoiceSignal;
        if (signal.chat_key !== chatKey) return;
        if (signal.signal_type === "offer") {
          if (callState === "idle") setIncomingOffer(signal);
        } else if (signal.signal_type === "answer" && peerRef.current) {
          await peerRef.current.setRemoteDescription(new RTCSessionDescription(signal.payload));
          for (const candidate of pendingIceRef.current.splice(0)) {
            try { await peerRef.current.addIceCandidate(new RTCIceCandidate(candidate)); } catch { /* stale ICE candidate */ }
          }
        } else if (signal.signal_type === "ice" && signal.payload) {
          if (peerRef.current?.remoteDescription) {
            try { await peerRef.current.addIceCandidate(new RTCIceCandidate(signal.payload)); } catch { /* stale ICE candidate */ }
          } else pendingIceRef.current.push(signal.payload as RTCIceCandidateInit);
        } else if (signal.signal_type === "hangup") {
          closeVoiceCall();
        }
      }).subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [chatKey, userId, supabase, callState]);

  useEffect(() => () => closeVoiceCall(), []);

  async function findPartner() {
    if (!userId || busy) return;
    setBusy(true); setConnected(false); setMatch(null); setRoom(null); setMessages([]);
    setStatus("Finding someone...");
    try {
      const { data, error } = await supabase.rpc("find_stranger");
      if (error) throw error;
      const found = data as Match | null;
      if (found?.id) {
        setMatch(found); setConnected(true); setStatus("You're connected. Say hello!");
        const { data: oldMessages } = await supabase.from("messages").select("*").eq("match_id", found.id).order("created_at");
        if (oldMessages) setMessages(oldMessages as Message[]);
      } else {
        setStatus("You're in the queue. Keep this tab open while we find a match.");
        let attempts = 0;
        const timer = window.setInterval(async () => {
          attempts++;
          const { data: result } = await supabase.rpc("get_my_active_match");
          if (result && (result as Match).id) {
            window.clearInterval(timer);
            const m = result as Match;
            setMatch(m); setConnected(true); setStatus("You're connected. Say hello!");
            const { data: oldMessages } = await supabase.from("messages").select("*").eq("match_id", m.id).order("created_at");
            if (oldMessages) setMessages(oldMessages as Message[]);
            setBusy(false);
          } else if (attempts >= 60) {
            window.clearInterval(timer); setStatus("No match yet. Try again in a moment."); setBusy(false);
          }
        }, 2000);
        return;
      }
    } catch (e) { setStatus(e instanceof Error ? e.message : "Something went wrong."); }
    setBusy(false);
  }

  async function createRoom(e: FormEvent) {
    e.preventDefault();
    if (!roomName.trim() || roomPassword.length < 4) {
      setStatus("Enter a room name and a password with at least 4 characters."); return;
    }
    setBusy(true); setStatus("Creating your private room...");
    const { data, error } = await supabase.rpc("create_private_room", {
      p_room_name: roomName.trim(), p_password: roomPassword
    });
    setBusy(false);
    if (error) { setStatus(error.message); return; }
    const result = Array.isArray(data) ? data[0] : data;
    if (!result?.room_id) { setStatus("Room could not be created."); return; }
    const newRoom: Room = { room_id: result.room_id, room_code: result.room_code, room_name: result.room_name };
    setRoom(newRoom); setMatch(null); setMessages([]); setConnected(true);
    setStatus("Room created! Share the room code and password with your friend.");
    const { data: oldMessages } = await supabase.from("room_messages").select("*").eq("room_id", newRoom.room_id).order("created_at");
    if (oldMessages) setMessages(oldMessages as Message[]);
  }

  async function joinRoom(e: FormEvent) {
    e.preventDefault();
    if (!roomCode.trim() || !joinPassword) { setStatus("Enter both room code and password."); return; }
    setBusy(true); setStatus("Checking room password...");
    const { data, error } = await supabase.rpc("join_private_room", {
      p_room_code: roomCode.trim().toUpperCase(), p_password: joinPassword
    });
    setBusy(false);
    if (error) { setStatus("Could not join. Check the room code and password."); return; }
    const result = Array.isArray(data) ? data[0] : data;
    if (!result?.room_id) { setStatus("Room not found or password is incorrect."); return; }
    const joined: Room = { room_id: result.room_id, room_code: result.room_code, room_name: result.room_name };
    setRoom(joined); setMatch(null); setMessages([]); setConnected(true);
    setStatus(`You joined ${joined.room_name}.`);
    const { data: oldMessages } = await supabase.from("room_messages").select("*").eq("room_id", joined.room_id).order("created_at");
    if (oldMessages) setMessages(oldMessages as Message[]);
  }

  async function sendMessage(e: FormEvent) {
    e.preventDefault();
    const body = draft.trim();
    if (!body || (!match && !room) || !userId) return;
    if (body.length > 1000) { setStatus("Message is too long (maximum 1000 characters)."); return; }
    setDraft("");
    const query = room
      ? supabase.from("room_messages").insert({ room_id: room.room_id, sender_id: userId, body })
      : supabase.from("messages").insert({ match_id: match!.id, sender_id: userId, body });
    const { error } = await query;
    if (error) { setDraft(body); setStatus("Message could not be sent."); }
  }

  async function leaveChat() {
    closeVoiceCall();
    if (match) await supabase.rpc("leave_match", { p_match_id: match.id });
    setMatch(null); setRoom(null); setMessages([]); setConnected(false); setBusy(false);
    setStatus("You left the conversation.");
  }


  function relativeActive(lastSeen: string) {
    const seconds = Math.max(0, Math.floor((Date.now() - new Date(lastSeen).getTime()) / 1000));
    if (seconds < 90) return "Active now";
    if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ago`;
    return `${Math.floor(seconds / 86400)} days ago`;
  }

  return (
    <main className="shell">
      <header className="topbar">
        <a className="wordmark" href="/">DEVIL CHATS<span className="dot">.</span></a>
        <span className="privacy-pill"><i /> ANONYMOUS MODE</span>
      </header>

      <section className="hero">
        <div className="eyebrow">NO PROFILES. NO PRESSURE. JUST PEOPLE.</div>
        <h1>Talk to someone.<br /><span>Be anyone.</span></h1>
        <p className="intro">Meet a stranger at random, or create a password-protected room for people you choose.</p>
      </section>

      <section className="name-card">
        <form onSubmit={saveDisplayName} className="name-form">
          <label htmlFor="display-name">YOUR CHAT NAME</label>
          <input id="display-name" value={nameDraft} onChange={e => setNameDraft(e.target.value)} placeholder="Choose a display name" maxLength={24} />
          <button type="submit" disabled={!userId || !nameDraft.trim()}>SAVE NAME</button>
        </form>
        <span className="name-hint">This name is shown to other people. You can use a nickname.</span>
        {nameStatus && <span className="name-status">{nameStatus}</span>}
      </section>

      <section className="chat-card">
        <div className="mode-tabs">
          <button className={mode === "random" ? "active" : ""} onClick={() => { setMode("random"); leaveChat(); }}>RANDOM CHAT</button>
          <button className={mode === "private" ? "active" : ""} onClick={() => { setMode("private"); leaveChat(); }}>PRIVATE ROOM</button>
        </div>

        {mode === "private" && !room && (
          <div className="room-setup">
            <div className="room-intro"><h2>Your room. Your people.</h2><p>Create a room and share its code + password, or join a friend's room.</p></div>
            <div className="room-forms">
              <form onSubmit={createRoom} className="room-form">
                <h3>CREATE A ROOM</h3>
                <input value={roomName} onChange={e => setRoomName(e.target.value)} placeholder="Room name" maxLength={40} required />
                <input value={roomPassword} onChange={e => setRoomPassword(e.target.value)} placeholder="Set password (min. 4 characters)" type="password" minLength={4} required />
                <button className="primary" disabled={busy || !userId}>CREATE PRIVATE ROOM</button>
              </form>
              <form onSubmit={joinRoom} className="room-form">
                <h3>JOIN A ROOM</h3>
                <input value={roomCode} onChange={e => setRoomCode(e.target.value)} placeholder="Enter room code" maxLength={10} required />
                <input value={joinPassword} onChange={e => setJoinPassword(e.target.value)} placeholder="Enter room password" type="password" required />
                <button className="primary secondary-button" disabled={busy || !userId}>JOIN WITH PASSWORD</button>
              </form>
            </div>
          </div>
        )}

        <div className="card-head">
          <div><div className="card-title">{room ? room.room_name : mode === "private" ? "Private room chat" : "Stranger chat"}</div><div className="subline">Your identity stays private to other users.</div></div>
          <div className={`state ${connected ? "online" : ""}`}><i />{connected ? "CONNECTED" : "NOT CONNECTED"}</div>
        </div>

        {room && (
          <div className="room-share">
            <div><small>ROOM CODE</small><strong>{room.room_code}</strong></div>
            <p>Share this code <b>and your room password</b> with invited people. Keep the password private.</p>
          </div>
        )}

        <div className="chat-window">
          {!connected ? (
            <div className="empty-state"><div className="orbit"><span>?</span></div><h2>{mode === "private" ? "A private space for your circle." : "Someone out there is waiting."}</h2><p>{mode === "private" ? "Create a room or join one with a room code and password." : "Tap the button below to find a random chat partner."}</p></div>
          ) : (
            <div className="messages">
              <div className="system-note">Stay respectful. Never share passwords, financial details, or personal information.</div>
              {messages.map((m) => (
                <div key={m.id} className={`message ${m.sender_id === userId ? "mine" : "theirs"}`}>
                  <span className="sender">{m.sender_id === userId ? displayName || "YOU" : presenceList.find(p => p.user_id === m.sender_id)?.anon_name || "MEMBER"}</span>{m.body.startsWith("__VOICE__:") ? (voiceUrls[m.id] ? <audio className="voice-player" controls preload="none" src={voiceUrls[m.id]} /> : <p>Loading voice message…</p>) : <p>{m.body}</p>}
                  <time>{new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
                </div>
              ))}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {connected && (
          <>
            <form className="composer" onSubmit={sendMessage}>
              <input value={draft} onChange={e => setDraft(e.target.value)} placeholder="Write a message..." maxLength={1000} aria-label="Message" />
              <button className="send" type="submit" disabled={!draft.trim()}>SEND ↗</button>
            </form>
            <div className="voice-toolbar">
              <button className={recording ? "voice-button recording" : "voice-button"} onClick={recording ? stopRecording : startRecording} type="button">{recording ? "■ STOP RECORDING" : "🎙 VOICE MESSAGE"}</button>
              {callState === "idle" && <button className="voice-button call-button" onClick={startVoiceCall} type="button">☎ LIVE VOICE CALL</button>}
              {(callState === "calling" || callState === "connected") && <button className="voice-button recording" onClick={hangUp} type="button">{callState === "calling" ? "CANCEL CALL" : "END CALL"}</button>}
              <audio ref={remoteAudioRef} autoPlay playsInline />
              {callState !== "idle" && <span className="call-status">{callState === "calling" ? `Calling ${callPeerName || "member"}…` : `Voice call · ${callPeerName || "connecting"}`}</span>}
              {incomingOffer && <div className="incoming-call"><span>Incoming voice call</span><button className="voice-button call-button" onClick={acceptVoiceCall} type="button">ACCEPT</button><button className="voice-button" onClick={() => { void sendVoiceSignal(incomingOffer.sender_id, "hangup", {}); setIncomingOffer(null); }} type="button">DECLINE</button></div>}
            </div>
          </>
        )}

        <div className="actions">
          {mode === "random" && !connected && <button className="primary" onClick={findPartner} disabled={!userId || busy}>{busy ? <><span className="spinner" /> FINDING A STRANGER</> : "START ANONYMOUS CHAT"}</button>}
          {connected && <button className="danger" onClick={leaveChat}>LEAVE CHAT</button>}
          <p className="status-text">{status}</p>
        </div>
      </section>


      <section className="presence-card">
        <div className="presence-heading">
          <div><span className="eyebrow">COMMUNITY PULSE</span><h2>Who's around?</h2></div>
          <span className="presence-total"><i /> {presenceList.filter(p => Date.now() - new Date(p.last_seen).getTime() < 90000).length} ONLINE</span>
        </div>
        <p className="presence-caption">Anonymous visitors seen recently. Online status updates about every 30 seconds.</p>
        <div className="presence-list">
          {presenceList.length === 0 ? <span className="presence-empty">No recent visitors yet.</span> : presenceList.map(p => {
            const online = Date.now() - new Date(p.last_seen).getTime() < 90000;
            return <div className="presence-person" key={p.user_id}>
              <span className={`presence-avatar ${online ? "is-online" : ""}`}>{p.anon_name.slice(-2)}</span>
              <span className="presence-name">{p.anon_name}</span>
              <span className="presence-time">{relativeActive(p.last_seen)}</span>
            </div>;
          })}
        </div>
      </section>

      <section className="features">
        <div><b>01</b><h3>Stay anonymous</h3><p>No public profile or display name needed.</p></div>
        <div><b>02</b><h3>Private rooms</h3><p>Invite people using a room code and password.</p></div>
        <div><b>03</b><h3>Voice chat</h3><p>Send voice messages or start a live one-to-one voice call.</p></div>
      </section>
      <footer><span>DEVIL CHATS © {new Date().getFullYear()}</span><span>Be respectful. Stay safe. Keep it human.</span></footer>
    </main>
  );
}
