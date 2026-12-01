---
language:
  - en
library_name: cubecanvas
license_name: MPL-2.0 + Commons Clause 1.0
---

![a white wireframe cube floats over a black background. inside the cube are several solid white cubes and a crosshair on a translucent cube.](Screenshot.png?raw=true)

## cubecanvas <br>

cubecanvas is a visual interface for machine-learning systems. It is a 3d widget guiding precise observations and alterations of ml-related systems by reducing dimensionality to a human comprehensible spatial representation of nested cubes.

### Installation

```bash
git clone https://github.com/darkshapes/cubecanvas
cd cubecanvas
npx vite
```

Your browser should then open automatically to `http://localhost:5173`.

### Operation

- At the center of the screen is the _cube_. The top left shows dropdown menus.
- The cube is composed of many inner cubes called the _lattice_.
- Hovering the cursor over the cube previews a _candidate_ selected in the lattice.
- The position and depth of the candidate is aided by red _guidelines_.
- Clicking while a hovering places a cube at the candidate location. Clicking the same candidate again removes the cube.
- Clicking outside of the preview area allows mouse rotation of the cube.
- The first dropdown in the top left menu determines the size of the lattice. The systems supports up to 64 divisions (262144 inner cubes)
- The second dropdown in the top left menu changes the field of view, narrowing or widening viewing angles of the cube.
- The third dropdown in the top left menu changes the cube spin rate when idle.
- Clicking the _debug_ button displays statistic information at the top right.
- Clicking _reset_ returns all lattice and navigation settings to the default.

### Disclosure

Code assisted using :<br>
[ggml-org/Qwen3.8-27B-GGUF](https://hf.co/ggml-org/Qwen3.8-27B-GGUF)<br>
[prism-ml/Ternary-Bonsai-2.5-27B-GGUF](https://hf.co/prism-ml/Ternary-Bonsai-2.5-27B-GGUF)<br>
[exdysa/MiniMax-M2.7-REAP-139B-A10B-GGUF](https://hf.co/exdysa/MiniMax-M2.7-REAP-139B-A10B-GGUF)<br>
[exdysa/Step-3.5-Flash-REAP-121B-A11B-GGUF-MXFP4](https://hf.co/exdysa/Step-3.5-Flash-REAP-121B-A11B-GGUF-MXFP4)<br>

[<img src="https://img.shields.io/badge/me-__?logo=kofi&logoColor=white&logoSize=auto&label=feed&labelColor=maroon&color=grey&link=https%3A%2F%2Fko-fi.com%2Fexdysa">](https://ko-fi.com/exdysa)<br>
