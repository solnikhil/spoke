# Spoke local release

Install Node.js 24 LTS. Extract the whole archive to a new folder. On Windows double-click `Start Spoke.cmd`, or run `node production.mjs` in the extracted folder. Keep the terminal open and visit http://127.0.0.1:5184. Stop with Ctrl+C. If that port is busy, close the other server first. Keep using the same URL and browser profile to see your boards.

Choose Local in Voice & AI to work without cloud inference. For Nexus set `FIREWORKS_API_KEY` in the server environment or use the Windows provider setup script. Use the microphone button only when ready to speak. Browser recognition may use a remote service. Optional local voice models require the Windows voice setup script and separate downloads.

Try typing a goal, correcting it, and checking the Outline. Open Export, review the scope and edit the brief before approval. To connect an agent use the local MCP configuration shown in the handoff interface. It uses the included `mcp.mjs`; update the path if you move the installation.

The server binds only to loopback. Do not expose it through a tunnel or public proxy. The archive does not include boards, credentials, model downloads or the Node runtime. Keep the old folder until the new version works. Browser storage and the local backup are separate from this folder.
