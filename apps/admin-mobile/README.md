# Admin - Apna Rojgar

Separate Expo app for admins. It uses the live API and database at `https://api.apnarojgarindia.com/api/v1`. It does not share a Metro port, bundle id, or `dev` script with the customer app, so `pnpm dev` does not start it.

Sign-in uses **admin mobile + password** (`POST /auth/admin-login`). Customer OTP login on the website and the user app is unchanged.

Passwords are not stored on the user. Each admin is one document in the `appmetadatas` collection. There is no screen or API to add one — insert the document in MongoDB.

## Add an admin (manual)

In `appmetadatas`, insert a document. The key must be `admin.login.` plus the 10-digit mobile:

```json
{
  "key": "admin.login.9876543210",
  "value": {
    "mobile": "9876543210",
    "password": "YourPassword"
  },
  "valueType": "json",
  "description": "Admin app sign-in for 9876543210"
}
```

To add another admin, insert another document with a different mobile in both `key` and `value.mobile`. Do not edit the promotion-amount document.

`password` may be plain text or a bcrypt hash. A plain password is replaced with a bcrypt hash in this same document on the first successful sign-in.

The mobile must already belong to a registered user. The first successful sign-in sets that user's role to `ADMIN` when it is not already an admin.

Example hash (from `apps/backend`):

```bash
node -e "import('bcryptjs').then(({default:b})=>b.hash('YourPassword',10).then(console.log))"
```

Paste the printed hash into `value.password` if you do not want the plain password stored.

## Run on a phone (Expo Go)

Install Expo Go on the phone, then from the repo root:

```bash
pnpm dev:admin
```

The phone and the computer must be on the same Wi‑Fi. Scan the QR code in Expo Go. Restart Metro after changing `apps/admin-mobile/.env`.

Deploy the backend with the new `/auth/admin-login` route before relying on password login against production.

## Install an APK that does not need this computer

From `apps/admin-mobile`, after `npx eas login`:

```bash
npx eas init
npx eas build --profile preview --platform android
```

Do not reuse the customer EAS project id.
