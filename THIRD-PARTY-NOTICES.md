# Third-party notices

This project's own code is under the MIT licence (`LICENSE`). It includes, unchanged or
adapted, the following Apache-2.0 works. Their licence text ships next to them in each
published site.

| Component | Where | Licence | Source | Changes |
| --- | --- | --- | --- | --- |
| Agentic web browser runtime (from nsdeploy, as edited by the agentify-website skill) | `site-*/runtime/` | Apache-2.0, `site-*/runtime/LICENSE.txt` | https://github.com/cognizant-ai-labs/agentic-web, `skills/agentify-website/runtime/` at commit `c670081c4b15610d68901e3ff648e5ae03ad7e6f` | None. Copied byte for byte; a test and the release check verify it. |
| Assistant mount (confirmation dialog, consent focus) | `shared/assistant-mount.js` → `site-*/js/assistant-mount.js` | Apache-2.0 (same licence as above) | Adapted from `skills/agentify-website/templates/site.js` in the same repo and commit | Modified: made configurable for both sites; adds sly_data, step-limit message, peer-fetch timeout, settings labels and key deletion fixes. The file header says so. |
| Action bridge page | `site-*/bridge/action-bridge.html` | Apache-2.0 (same licence as above) | Written by the repo's `build_network.mjs` from `templates/bridge/action-bridge.html` | None (generated). |
| jsQR 1.4.0 | `site-*/vendor/jsQR.js` | Apache-2.0, `site-*/vendor/jsQR-LICENSE.txt` | https://github.com/cozmo/jsQR (npm `jsqr@1.4.0`, `dist/jsQR.js`) | None. |

Dev-only tools (not published in the sites; installed with `npm ci --ignore-scripts` in
`tools/`): `qrcode` (MIT), `pngjs` (MIT), `jpeg-js` (BSD-3-Clause), `jsqr` (Apache-2.0).
