# DEVIL CHATS

A dark-themed anonymous chat MVP built with Next.js 14 and Supabase.

## Features

- Anonymous sign-in (no email required; enable Anonymous Sign-Ins in Supabase)
- User-selected display name / nickname
- Random stranger text chat
- Password-protected private rooms (share both room code and password)
- Realtime text messages
- Voice messages in random chats and private rooms (record, stop, send, play)
- Live one-to-one voice calls using browser WebRTC
- Online / last-active visitor list

## Setup

1. Create a Supabase project.
2. In **Authentication → Providers**, enable **Anonymous Sign-Ins**.
3. Run the complete `supabase/schema.sql` file in Supabase **SQL Editor**. It creates the tables, RLS policies, private voice-message Storage bucket, and WebRTC signaling table.
4. In **Database → Publications**, make sure `messages`, `room_messages`, and `voice_signals` are included in `supabase_realtime`. The schema adds `voice_signals` automatically when the publication exists; add the two message tables if they are not already enabled.
5. Copy `.env.example` to `.env.local` and add your Supabase Project URL and anon/public key.
6. Install and run:

   ```bash
   npm install
   npm run dev
   ```

7. For Vercel, import the GitHub repository and set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in Project Settings → Environment Variables.

## Voice feature notes

- Voice messages are private files in the `voice-messages` Supabase Storage bucket. Each message gets a signed playback URL.
- Live calls are peer-to-peer WebRTC. The current UI calls the other person in a random chat, or the first other member found in a private room; this is a one-to-one call, not a multi-person conference.
- The browser will ask users for microphone permission. The site must run on HTTPS in production (localhost is also allowed for development).
- The included Google STUN server helps peers discover network routes. Some mobile networks, corporate networks, or restrictive NATs require a TURN server for reliable calls. Add a trusted TURN provider for production.
- WebRTC audio is peer-to-peer; Supabase is used only for call signaling. Do not describe this MVP as completely anonymous or untraceable.
- Voice message upload limit is 8 MB per recording.

## Before public launch

Add rate limits, block/report tools, moderation and abuse handling, age policy/assurance, privacy/retention policy, monitoring, stale data cleanup, and a TURN service. Test microphone permissions, playback, calls, and realtime policies on real devices and networks.

Never expose the Supabase service-role key in frontend code.
