# Confidential Intents Guard — Chrome Extension (Manifest V3)

A lightweight browser sidecar for the local Guard backend (`privacy-intents-mvp/web.py`).
It sends a natural-language swap prompt to `POST /api/run`, renders the Firewall decision
(`ALLOW` emerald · `WARN` amber · `BLOCK` rose), shows the sanitized diff summary, and
offers one-click **Copy Safe Prompt** for the reviewed request. It never signs, submits or
custodies anything — execution stays **DRY_RUN_ONLY**.

## Install (unpacked)

The packaged archive is served by the web console at
`web-ui/public/downloads/confidential-intents-guard-ext.zip`.

1. Download and unzip `confidential-intents-guard-ext.zip` into a folder containing
   `manifest.json` at its root.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and
   choose that folder.
3. Start the local Guard backend (`cd privacy-intents-mvp && python3 web.py`), open the
   extension, confirm the backend status pill is green, and try **BNB Fingerprint** or
   **Prompt Injection**.

Use the gear button to change the backend URL (default `http://127.0.0.1:8765`) and, if
your deployment requires it, add a bearer token. Custom origins request Chrome host
permission for that origin only; the token stays in `chrome.storage.local` and is never
bundled into the extension.

## Permissions

- `storage` — remember the configured server URL, optional bearer token and policy.
- `host_permissions` — loopback HTTP backends (`127.0.0.1` / `localhost`, default port
  `8765`).
- `optional_host_permissions` — requested only for a custom backend origin you explicitly
  save in settings.

No `activeTab`, `scripting`, tabs, cookies or wallet permissions are requested. The popup
makes plain `fetch` calls to `/readyz` and `/api/run` and renders every response field with
`textContent` (no `innerHTML`, no `dangerouslySetInnerHTML`, no remote scripts).

## Repack

```bash
cd privacy-intents-mvp
bash scripts/pack_extension.sh
# → web-ui/public/downloads/confidential-intents-guard-ext.zip
```
