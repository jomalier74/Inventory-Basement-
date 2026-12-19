# Basement inventory

Number every shelf section and tote, take photos (outside, inside, and your handwritten list),
have the list read into items automatically, and search for anything to see which tote and shelf it's in.

## Install on Android
1. Open **Releases** on this page (right side, or Code ▸ Releases) and tap the newest **Basement.apk**.
2. Tap the download, then **Install** (allow "Install unknown apps" for Chrome if asked).
3. New builds install over the old one and keep your totes.

Or use it in a browser: open the GitHub Pages link in Chrome ▸ ⋮ ▸ **Add to Home screen / Install**.

## Reading handwriting
- The Android app reads neat writing for free on the phone.
- For messy handwriting, and "Identify items from inside photos", add a Claude API key in Settings
  (console.anthropic.com, about a cent per photo). The key stays on that phone.

## Share with your wife (free Firebase sync)
Do this once, on the first phone. If you already set up Firebase for the Today app, skip to step 5
and use the same project.
1. Go to **console.firebase.google.com** ▸ Add project ▸ name it ▸ (Analytics off) ▸ Create.
2. **Build ▸ Firestore Database ▸ Create database** ▸ Production mode ▸ pick a location near you.
3. **Firestore ▸ Rules** ▸ replace everything with the rules below ▸ Publish.
4. **Build ▸ Authentication ▸ Get started ▸ Sign-in method ▸ Anonymous ▸ Enable**.
5. **Project settings (gear) ▸ Your apps ▸ Web (</>)** ▸ register any name ▸ copy the `firebaseConfig = { ... }` block.
6. In the app: **Settings (gear) ▸ paste it ▸ Connect**.
7. Tap **Copy sync key** and send it to your wife. On her phone: install the app ▸ Settings ▸ paste the key ▸ Connect.

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /families/{fam}/{document=**} {
      allow read, write: if request.auth != null;
    }
  }
}
```

Photos are shrunk and kept in Firestore, so the free plan holds thousands of them.
