# Connect the teacher app

The website already works as a **local trial**: open [the teacher app](https://andrescortez01.github.io/app/) and choose **Try it in this browser**. That copy stays on one device.

To let a teacher sign in and keep classes when they switch computers, connect a free Supabase project. You do not install anything. You copy two values into one file.

Do **not** put the `service_role` key in the website. That key can see every teacher's data. The app refuses to start if that key is pasted in.

## 1. Create a Supabase project

1. Go to [https://supabase.com](https://supabase.com) and create a free account.
2. Click **New project**.
3. Pick a name, a database password (save it somewhere safe), and a region close to you.
4. Wait until the project says it is ready.

The free project can pause if nobody uses it for a while. Open the project on the Supabase website and restore it if the app suddenly cannot sign in.

## 2. Create the tables

1. In the project, open **SQL Editor**.
2. Click **New query**.
3. Open the file `supabase/schema.sql` in this repository (on GitHub: open the file, click **Raw**, and copy it all).
4. Paste it into the SQL editor and click **Run**.
5. You should see a success message. This creates the classes, students, sheet, rows, audit log, check-in settings, and outbox, and turns on row-level security so each teacher only sees their own rows.

## 3. Turn on email sign-in

1. Open **Authentication**, then **Sign In / Providers** (it may be labeled **Providers**).
2. Make sure **Email** is enabled.
3. Leave the rest of the email switches as Supabase set them. Teachers sign in with a link sent to their email.

## 4. Set the site address

1. Open **Authentication**, then **URL Configuration**.
2. Set **Site URL** to:

   `https://andrescortez01.github.io/app/`

3. Under **Redirect URLs**, add the same address and save:

   `https://andrescortez01.github.io/app/`

The sign-in link sends the teacher back to that page. They should open the link in the same browser they requested it from.

## 5. Copy the URL and the anon key

1. Open **Project Settings** (the gear), then **API** or **API Keys**.
2. Copy the **Project URL**. It looks like `https://abcdefgh.supabase.co`.
3. Copy the **anon public** key. It is a long value that starts with `eyJ`.
4. Ignore the **service_role** key. Do not copy it.

## 6. Paste them into the website

1. On GitHub, open this repository.
2. Click **app**, then **config.js**.
3. Click the pencil icon to edit.
4. Paste the Project URL between the quotes on `SUPABASE_URL`.
5. Paste the anon public key between the quotes on `SUPABASE_ANON_KEY`.
6. Leave both lines as quotes with nothing else inside them if you want to stay in the local trial.
7. Click **Commit changes**. The live site updates a minute or two later.

When both values are filled in, the app shows **Sign in** instead of **Setup needed**.

## 7. Optional: Google sign-in

Skip this until email sign-in works.

1. In Google Cloud, create an OAuth client of type **Web application**.
2. Under **Authorized redirect URIs**, add the callback Supabase shows on the Google provider page. It looks like `https://abcdefgh.supabase.co/auth/v1/callback`.
3. In Supabase, open **Authentication → Providers → Google**, turn it on, and paste the Google **Client ID** and **Client secret**.
4. The **Continue with Google** button on the app then works. If Google is not set up, the button shows the error Supabase returns and email sign-in still works.

## What you still type in yourself

- Supabase Project URL
- Supabase anon public key
- Google Client ID and Client secret, only if you want Google sign-in

The FormSubmit address on the demo page is already set. Do not change it.
