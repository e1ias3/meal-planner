# Household server setup

This turns on sharing, sign-in and photo reading for the hosted app at
https://e1ias3.github.io/meal-planner/ so nobody in the household needs a Claude account.

What it costs: Supabase free plan ($0) and the Claude API, pay as you go. Photo reading uses
Claude Haiku 5.5 at about a tenth of a cent per shelf photo. Barcode and nutrition lookups
(Open Food Facts, USDA) are free. Each person is capped at 60 photo or recipe readings a day.

You do steps 1 to 5 once, in a browser. It takes about 20 minutes.

## 1. Make the Supabase project

1. Sign up at https://supabase.com (free plan) and create a new project, for example
   "household-meals". Pick the region closest to you.
2. Write down the **database password** you choose. You need it in step 4.
3. When the project is ready, open **Project Settings > API** (or **Connect**) and copy:
   - the **Project URL** (looks like `https://abcd1234.supabase.co`)
   - the **anon / publishable key**
   These two are public by design. The sharing rules in the database stop anyone outside
   your household from reading or changing anything.

## 2. Make the Claude API key

1. Sign up at https://console.anthropic.com.
2. Under **Billing**, add a card and buy the smallest credit amount. Set a **monthly spend
   limit** (for example $5) so the bill can never surprise you.
3. Under **API keys**, create a key. Copy it. Don't paste it anywhere else.

## 3. Give the key to Supabase, and set the sign-in address

In your Supabase project:

1. **Edge Functions > Secrets**: add `ANTHROPIC_API_KEY` with the key from step 2.
   Optional: `ALLOWED_ORIGIN` = `https://e1ias3.github.io`.
2. **Authentication > URL Configuration**: set **Site URL** to
   `https://e1ias3.github.io/meal-planner/` and add the same address under **Redirect URLs**.
3. Optional but handy on iPhone: **Authentication > Email Templates > Magic Link**, add the line
   `Or type this code in the app: {{ .Token }}`. Then people can type the code instead of tapping the link,
   which helps when the app is saved to the home screen.

## 4. Let GitHub set up the database and the photo reader

In the GitHub repository, open **Settings > Secrets and variables > Actions**.

Under **Secrets**, add:

| Name | Value |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | Make one at https://supabase.com/dashboard/account/tokens |
| `SUPABASE_PROJECT_REF` | The `abcd1234` part of the Project URL |
| `SUPABASE_DB_PASSWORD` | The database password from step 1 |

Under **Variables**, add `SUPABASE_URL` (the Project URL) and `SUPABASE_ANON_KEY` (the anon key).
These keep the free project from pausing after a week without use.

Then open **Actions > Deploy Supabase (database + photo reader) > Run workflow**. It runs by
itself whenever the `supabase/` folder changes on `main`.

**Without GitHub:** open the Supabase **SQL Editor**, paste the whole file
`supabase/migrations/20261215000000_household_sharing.sql`, and run it. Then in
**Edge Functions**, create a function named `ai` and paste `supabase/functions/ai/index.ts`.

## 5. Connect the app and invite the household

1. Send Claude the Project URL and anon key, and it will build them into the app. Or open the app,
   tap 👥, open **Household server settings** at the bottom of Sharing, and paste them there.
2. On your phone, tap 👥, sign in with your email, and tap **Start our household**. Whatever is
   already in the app on that phone is copied in.
3. Tap **Share** next to the invite link and send it to each person. They open it, sign in with
   their own email, and they're in. After the first person starts the household, nobody can make
   another one, so the invite link is the only way in.

**Bringing over what's in the Claude version:** in the Claude artifact, tap 👥 > **Copy JSON**.
On the hosted app, before tapping Start our household, paste it under 👥 > **Import pasted JSON**.

## If something goes wrong

- "Photo reading is not switched on": the `ANTHROPIC_API_KEY` secret is missing, or the function
  wasn't deployed (step 4).
- "The AI account is out of credit": add credit at console.anthropic.com.
- Sign-in emails don't arrive: Supabase's built-in email sends only a few per hour. Wait a few
  minutes, check spam, or connect your own email provider under Authentication > SMTP.
- To change the model or the daily cap, add the secrets `AI_MODEL` or `AI_DAILY_LIMIT_PER_PERSON`.
