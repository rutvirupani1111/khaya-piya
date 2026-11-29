# KhayaPiya

**Snap the restaurant bill, tap who ate what, and everyone pays their own exact share by UPI before leaving the table.**

Live: https://khaya-piya.vercel.app

KhayaPiya is a bill splitter built like a small Indian eatery. The bill comes out of a KOT printer at the
counter, every dish is a katori you put on the thali of whoever ate it, taxes and service sit in chutney jars
on a shelf, and the host keeps a brass galla that fills up as friends pay. It is written in Hinglish first, with
English and Hindi a tap away. Money is whole paise from start to finish, so the shares always add up to the
bill, to the paisa.

## What it does

**At the counter (no account needed)**
- Take a photo of the bill, pick one from the gallery, or type it (`2 naan 80, 3 chai 15 each`). The photo is read
  on the phone itself (tesseract.js in a web worker) band by band, so lines print while it reads; it stays on the phone.
- **Mushkil bill? Gemini se padhwao.** When the phone's reading looks shaky (low confidence, a Hindi bill, or lines
  that miss the printed total), the Counter offers a second reader. One sheet says plainly that the photo will go to
  Google's Gemini and what the free tier allows Google to do with it; nothing is sent unless you tap **Haan, bhejo**.
  Gemini's lines print on the KOT the same way, with GST, service charge, VAT, discount and round off as their own
  jars, and one **Wapas lo** brings the phone's reading back. The photo is never stored.
- Up to three photos for a long bill, a Hindi mode for Devanagari bills, autocomplete from dishes you have typed before.
- Lines whose numbers look shaky are flagged with the crop of the photo they came from; a line read twice and
  a total that does not match the printed Grand Total are pointed out.

**At the table**
- Drag a katori onto a thali, or pick a katori and tap plates. Shared dishes tie their thalis together; cut the
  roti for uneven shares (2 : 1, thirds, any twelfths). Split "3 x chai" one by one.
- Seat a whole Khata group in one tap, or "same seating as last time". Android can pick names from contacts.

**On the masala shelf**
- CGST, SGST, IGST, VAT (only on drinks), service charge, packing, tip, discount and round off, each as a jar.
  A charge can be a percent or an amount, cover all lines or some, split by what each person had or equally,
  or be marked as already included in the prices. The service charge can be dropped (it is optional in India).
- Every leftover paisa goes to whoever had the largest remainder, and the page says who got it and why.

**The room**
- One link (WhatsApp share, QR) opens a leather bill folder on each friend's phone. They type their name or
  pick their seat, tap what they ate, and see their coupon: their lines, their share of every charge, a UPI
  button for the exact amount and a QR for paying from another phone.
- The host's galla shows each seat: Bheja, Mila, Nahi aaya, Cash mein mila, with undo. The host can still fix
  lines and charges, lock the bill, finalise it, hand the galla to another phone with a one-time link that asks
  before it moves, and close the room (names and UPI ID are wiped).
- Works offline: taps wait in the phone's queue and go when the network is back. A plain HTML fallback works
  even without JavaScript. Rooms close on their own after 30 days (demo rooms after 24 hours).

**The khata (optional, passkey sign-in)**
- Passkey accounts: the phone's fingerprint or screen lock, no password, no OTP.
- Groups for a flat, an office lunch or a trip. Expenses split equally, by shares or by exact amounts. A room
  opened from a group writes the bill and every Mila into the group by itself.
- "Hisaab barabar karo" shows who pays whom in as few transfers as possible, with a UPI button that shows the
  real UPI ID it pays, and a WhatsApp reminder.
- Trust built in: a person who joined with their own account is the only one who can change their name or UPI ID;
  every UPI ID change is written down and shown as "UPI ID badla: who, when". "Kaat do" strikes an entry out
  for everyone with who did it; whoever wrote it, struck it, or owns the group can bring it back.
- Invite links, CSV export (numbers stay numbers in Excel), searchable history of past bills, and
  "Khata band karo" to erase the account and the groups it made.

**Around it**: installable PWA with share-to-app for bill photos, Hinglish, English and Hindi, a calm mode
with less motion, a day and night tubelight, keyboard-friendly sheets (Escape closes, focus stays inside).

## Stack

- Next.js 16 (App Router, route handlers on the Node runtime), React 19, TypeScript
- Tailwind CSS 4, `motion` for the animations, hand-drawn inline SVG for every prop
- Neon serverless Postgres (`@neondatabase/serverless`): HTTP queries, WebSocket transactions
- `@simplewebauthn` for passkeys, `zod` for request validation, `qrcode-generator`
- tesseract.js 5 loaded from jsDelivr only when a photo is picked
- `@google/genai` (Gemini API free tier, `gemini-3.5-flash-lite` with `gemini-3.6-flash` as fallback; on the free
  tier Flash-Lite answers in about a second and Flash took over half a minute), called only from `POST /api/bill/read`
  so the key never reaches the phone. `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL` swap either one.
- Vercel (Hobby) with one daily cron that deletes expired rooms

## Run it yourself, free

Everything fits in free tiers: a Neon free project, Vercel Hobby and a GitHub repo. No card needed.

1. **Database.** Create a free project at [neon.tech](https://neon.tech) and copy its connection string.
   Apply the schema in order (`db/migrations/0001_init.sql` to the latest) with
   `DATABASE_URL=postgres://... node scripts/migrate.mjs`, or paste the files into Neon's SQL editor.
2. **Environment.** Copy `.env.example` to `.env.local` and fill in:
   - `DATABASE_URL`: the Neon connection string
   - `CRON_SECRET`: any long random string (Vercel sends it to `/api/cron/expire`)
   - `IP_SALT`: any long random string (IPs are only ever stored as salted daily hashes)
   - `GEMINI_API_KEY` (optional): a free key from [Google AI Studio](https://aistudio.google.com/apikey), no card.
     Without it the Counter simply never offers Gemini. `GEMINI_DAILY_CAP` (optional, default 200) caps reads for
     the whole app per day; set it from AI Studio's rate-limit view for the project. Each internet connection (IP)
     gets 10 a day, so phones sharing one mobile network IP share those 10. Vercel gives a new environment variable
     only to the next deployment: after adding or removing the key, redeploy.
3. **Run.** `pnpm install` then `pnpm dev` (port 3712).
4. **Deploy.** Import the repo into Vercel (Hobby), add the same environment variables, deploy.
   `vercel.json` sets the Singapore region and the daily cron. Passkeys use the site's own host name, so they
   work on the Vercel URL and on localhost alike.

## Privacy

Bill photos stay on the phone. The one exception is a photo you choose to send to Gemini, after a sheet that
says where it goes; on the free tier Google may use it to improve its products. KhayaPiya does not store that photo
or Gemini's reply anywhere, in the database or the logs. The UPI ID is shown only to people who have joined the room, and is wiped
when the room closes. Room codes are random, unknown codes are rate-limited, and nothing is indexed.
