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

- At the center of the screen is the main cube. The top left shows dropdown menus, the top right shows statistic information.
- The main cube is composed of many inner cubes.
- Hovering the cursor over the main cube previews inner cube selection.
- Clicking while hovering over the main cube selects an inner cube.
- Clicking outside of the main cube (the area where the preview disappears) allows mouse rotation of the main cube.
- The first dropdown in the top left menu determines the number of inner cubes. The systems supports up to 32 divisions (32768 inner cubes)
- The second dropdown in the top left menu changes the field of view (ie: narrow or wide viewing angles).
- The third dropdown in the top left menu changes the rate the idle cube rotates around the central axis.

### Disclosure

Code assisted using :<br>
[exdysa/MiniMax-M2.7-REAP-139B-A10B-GGUF](https://hf.co/exdysa/MiniMax-M2.7-REAP-139B-A10B-GGUF)<br>
[exdysa/Step-3.5-Flash-REAP-121B-A11B-GGUF-MXFP4](https://hf.co/exdysa/Step-3.5-Flash-REAP-121B-A11B-GGUF-MXFP4)<br>

[<img src="https://img.shields.io/badge/me-__?logo=kofi&logoColor=white&logoSize=auto&label=feed&labelColor=maroon&color=grey&link=https%3A%2F%2Fko-fi.com%2Fexdysa">](https://ko-fi.com/exdysa)<br>
