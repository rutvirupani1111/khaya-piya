# KhayaPiya

**Split a restaurant bill with friends. Everyone pays their exact share by UPI.**

Live: https://khaya-piya.vercel.app

You photograph or type the bill, tap who had each dish, and send one link. Each friend opens it, sees their own
share with tax and service charge worked out, and pays you by UPI in one tap. Money is counted in whole paise
from start to finish, so the shares always add up to the bill, to the paisa. No sign-in is needed to split a bill.

The app is in English, Hindi and Hinglish (pick one from the header).

## How it works

The home page has four buttons: **Take a photo of the bill**, **Choose photo**, **Type the bill** and
**Try a sample bill**. A bill then goes through four steps.

**Step 1. Check the bill**
- A photo is read on the phone itself (tesseract.js in a web worker), so it never leaves the phone. Up to three
  photos for a long bill, and a Hindi mode for bills printed in Devanagari.
- A typed bill is read line by line, the way it is printed: serial numbers, quantities and rates
  (`2 Butter Naan x4 @ 60 240`), CGST, SGST, service charge, discount, round off and the Grand Total
  (also `Bill Amount`, `Net Amount` and the Hindi `कुल`). The restaurant name is picked up from the top line.
- Type the Grand Total printed on the bill and the app tells you if a line was missed or read twice.
  Numbers it is unsure about are flagged next to the part of the photo they came from. Tap any line to fix it.
- Optional: for a hard-to-read photo, you can ask Google's Gemini to read it. A sheet explains where the photo
  goes first, and nothing is sent unless you tap **Yes, send it**. Undo brings back the earlier lines.

**Step 2. Who had what**
- Under each dish, tap the names of the people who had it, or **Everyone**. A shared dish is split evenly.
- **Split unevenly** gives someone 2 shares if they had twice as much. "3 x Chai" can be split into 3 separate lines.
- Add friends by name, from the phone's contacts (Android), or all at once from one of your groups.

**Step 3. Taxes and charges**
- CGST, SGST, UTGST, IGST, VAT, service charge, packing, delivery, tip, discount and round off.
  Each can be a percent or an amount, cover the whole bill or only some dishes, and be split by what each person
  had or equally. A charge can be turned off (service charge is optional in India).
- The page shows what each person pays and confirms that the shares match the bill total.
  **See details** shows who got each leftover paisa of rounding and why.
- Enter your name and UPI ID, then send the bill to friends.

**Step 4. Collect money**
- You get one link and a QR code to share on WhatsApp or show at the table.
- A friend opens the link, picks their name, ticks what they had and sees their share, with a line-by-line
  breakdown. **Pay by UPI** opens their UPI app with your UPI ID and the exact amount filled in. A UPI QR code
  is there for paying from another phone.
- You see who has paid, confirm each payment, mark cash payments and undo mistakes. You can stop friends
  changing dishes, mark the bill final, hand the bill over to another phone, or close it. Closing lists who has
  not paid yet, erases names and your UPI ID, and keeps a summary of what was collected and what is still owed.
- If you change the bill after someone paid, their page shows the extra amount due or what you owe them back.

**Your bills.** Bills started on this phone are listed under **Your bills** in the menu, so an unfinished bill
can be continued after a reload.

**Groups (optional).** A running tab for a flat, an office lunch or a trip. Sign-in uses a passkey (the phone's
fingerprint or screen lock, no password and no OTP).
- Add spending: who paid, how much, for whom (equally, by shares or exact amounts). A bill split from a group
  adds itself to that group.
- **Who owes what** settles the tab in as few transfers as possible, with a UPI button for each payment.
- Invite links, a searchable list of past bills, CSV export, and a full history: entries are struck out rather
  than deleted, and every UPI ID change is recorded. A member who joined with their own account is the only one
  who can change their name or UPI ID. **Close my account** erases the account and the groups it made.

**Sample bill.** **Try a sample bill** opens a bill for 4 friends at Corner Irani Cafe (₹1,683.00) with a short
"Try this" guide on each step, ending with a preview of what a friend sees. No real money moves, and the
sample is deleted after 24 hours.

**Also:** installable on the home screen (Android can share a bill photo straight to the app), dark mode,
a "Less motion" setting, and keyboard-friendly dialogs.

## Stack

- Next.js 16 (App Router, route handlers on the Node runtime), React 19, TypeScript
- Tailwind CSS 4, `motion` for animation, inline SVG illustrations
- Neon serverless Postgres (`@neondatabase/serverless`)
- `@simplewebauthn` for passkeys, `zod` for request validation, `qrcode-generator` for QR codes
- tesseract.js 5, loaded from jsDelivr only when a photo is picked
- `@google/genai` for the optional Gemini reader (free tier, `gemini-3.5-flash-lite` with `gemini-3.6-flash` as
  fallback), called only from `POST /api/bill/read`, so the key never reaches the phone
- Vercel (Hobby), Singapore region, with one daily cron that deletes expired bills

## Run it yourself, free

Everything fits in free tiers: a Neon free project, Vercel Hobby and a GitHub repo. No card is needed.

1. **Database.** Create a free project at [neon.tech](https://neon.tech) and copy its connection string.
   Apply the migrations in order (`db/migrations/0001_init.sql` to the latest) with
   `DATABASE_URL=postgres://... node scripts/migrate.mjs`, or paste the files into Neon's SQL editor.
2. **Environment.** Copy `.env.example` to `.env.local` and fill in:
   - `DATABASE_URL`: the Neon connection string
   - `CRON_SECRET`: any long random string (Vercel sends it to `/api/cron/expire`)
   - `IP_SALT`: any long random string (IP addresses are only stored as salted daily hashes)
   - `GEMINI_API_KEY` (optional): a free key from [Google AI Studio](https://aistudio.google.com/apikey), no card.
     Without it the app never offers Gemini. `GEMINI_DAILY_CAP` (optional, default 200) limits Gemini reads for
     the whole app per day, and each IP address gets 10 a day. `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL`
     change the models.
3. **Run.** `pnpm install`, then `pnpm dev` (port 3712).
4. **Deploy.** Import the repo into Vercel (Hobby), add the same environment variables and deploy. `vercel.json`
   sets the region and the daily cron. Vercel applies a new or changed environment variable only to the next
   deployment, so redeploy after changing one. Passkeys use the site's own host name, so they work on the Vercel
   URL and on localhost alike.

## Privacy

Bill photos stay on the phone. The one exception is a photo you choose to send to Gemini, after a sheet that says
where it goes; on the free tier Google may use it to improve its products. KhayaPiya does not store that photo or
Gemini's reply, in the database or in logs. Your UPI ID is shown only to people who have joined the bill, and is
erased when the bill is closed. Bills close by themselves after 30 days (the sample after 24 hours). Bill codes
are random, guessing them is rate-limited, and nothing is indexed by search engines.
