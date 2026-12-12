export const firebaseConfig = {
  apiKey: "AIzaSyB7ATT_sGY2bJ7of9CD-zk9gSW8IwDN0Ws",
  authDomain: "digital-study-tools.firebaseapp.com",
  projectId: "digital-study-tools",
  storageBucket: "digital-study-tools.firebasestorage.app",
  messagingSenderId: "63087344669",
  appId: "1:63087344669:web:aa5b090d9dbe3e69175af4"
};

// Your two businesses. Each one has its own link:
//   .../study-tools/?brand=sharing   and   .../study-tools/?brand=study
// A customer only ever sees the name, Facebook page and WhatsApp of the link they opened.
export const BRANDS = {
  sharing: {
    name: "Subscription Sharing",
    whatsapp: "01555023900",
    facebook: "https://www.facebook.com/profile.php?id=100093206163645"
  },
  study: {
    name: "Digital Study Tools",
    whatsapp: "01772348206",
    facebook: "https://www.facebook.com/profile.php?id=61594057057590"
  }
};

// Used when someone opens the plain link with no ?brand=...
export const DEFAULT_BRAND = "study";

// Password given to new customer accounts you create in the admin panel.
// Customers are reminded to change it after their first login.
export const DEFAULT_PASSWORD = "123456";

// Welcome emails are sent from your Google Workspace address through a small Google Apps Script.
// Paste the "Web app URL" between the quotes after you deploy it. Leave empty = no emails sent.
export const MAIL = {
  scriptUrl: "https://script.google.com/macros/s/AKfycbwCOjDpvSH-eD0RVbs_0iI66lzd4Yef8ed1cLuWXsD5uNg65jJA1aqRnugW7gknpARW/exec"
};
