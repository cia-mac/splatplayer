# SplatPlayer

Open-source desktop app for playing temporal Gaussian Splat sequences as navigable 3D video.

Built with [Tauri v2](https://tauri.app/) + [Three.js](https://threejs.org/) + Rust.

## Features

- Load a folder of `.ply` Gaussian Splat files as a frame sequence
- Play/pause with adjustable FPS
- Scrub through frames with timeline slider
- Orbit camera controls (rotate, pan, zoom)
- Keyboard shortcuts: Space (play/pause), Arrow keys (prev/next frame), Cmd+O (open folder)
- Drag & drop folder support
- Native file dialogs via Tauri

## Requirements

- [Node.js](https://nodejs.org/) >= 18
- [Rust](https://www.rust-lang.org/tools/install) (stable)
- macOS (Apple Silicon or Intel)

## Getting Started

```bash
# Clone the repo
git clone https://github.com/cia-mac/splatplayer.git
cd splatplayer

# Install dependencies
npm install

# Run in development mode
npm run tauri dev
```

## PLY Format

SplatPlayer supports binary little-endian PLY files with Gaussian Splat properties:

- `x, y, z` — position
- `f_dc_0, f_dc_1, f_dc_2` — spherical harmonic DC color
- `opacity` — opacity (sigmoid-encoded)
- `scale_0, scale_1, scale_2` — scale (log-encoded)
- `rot_0, rot_1, rot_2, rot_3` — rotation quaternion

## Project Structure

```
splatplayer/
├── src/                    # Frontend (vanilla JS)
│   ├── index.html          # Main HTML
│   ├── app.js              # Three.js renderer + playback logic
│   ├── ply-parser.js       # Binary PLY parser
│   └── style.css           # Styles
├── src-tauri/              # Rust backend
│   ├── src/
│   │   ├── lib.rs          # Tauri commands (scan_directory, read_ply_file)
│   │   └── main.rs         # Entry point
│   ├── Cargo.toml
│   └── tauri.conf.json     # Tauri configuration
└── package.json
```

## License

MIT
