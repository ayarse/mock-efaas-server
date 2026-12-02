---
"efaas-mock-server": patch
---

Return the user photo the way eFaas does (base64 in JSON, `{"data":{"photo":"..."}}`), with a distinct generated picture per user, and accept POST on `/connect/userinfo`.
