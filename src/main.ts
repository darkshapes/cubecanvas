const canvas = document.getElementById("cube") as HTMLCanvasElement | null;
const ctx = canvas?.getContext("2d");

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas!.clientWidth;
  const h = canvas!.clientHeight;
  canvas!.width = w * dpr;
  canvas!.height = h * dpr;
  ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
}

window.addEventListener("resize", resize);
resize();

function frame() {
  ctx!.clearRect(0, 0, canvas!.clientWidth, canvas!.clientHeight);
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
