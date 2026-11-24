// Sole entry module; canvas setup, RAF loop and input wiring are added here in later phases.
const canvas = document.querySelector<HTMLCanvasElement>("#scene");
if (!canvas) throw new Error('index.html must provide <canvas id="scene">');
