# AI session native binding (Windows first backend)

Narrow Node-API v8 bridge for pinned NTFS directory handles and immutable no-replace publication. Not connected to LocalProvider, Host or plugins. Callers must establish project authorization and compare the opened root handle identity with the trusted project root token.

Build with Node 22 and Visual Studio C++ Build Tools using `node tools/build-ai-session-native.mjs`. The build helper pins node-gyp 10.3.1 and adds no runtime dependency. Compiled `.node` output is ignored by Git. This backend is Windows-only; non-Windows fails closed until a separately tested backend exists. Process-crash tests do not establish power-loss durability. Never expose the native module to plugins or browser code.
