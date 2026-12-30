import { useEffect, useRef } from "react";

export default function Starfield() {
  const sky = useRef<HTMLCanvasElement>(null);
  const stars = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const nebula = sky.current!,
      dust = stars.current!;
    let worker: Worker | undefined;
    let timer = 0;
    const generate = () => {
      const width = window.innerWidth,
        height = window.innerHeight;
      if (!width || !height) return;
      const ratio = Math.min(1.1, Math.sqrt(780000 / (width * height)));
      worker?.terminate();
      worker = new Worker(new URL("../lib/sky.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = ({
        data,
      }: MessageEvent<{ sky: ImageData; stars: ImageData }>) => {
        function draw(canvas: HTMLCanvasElement, image: ImageData) {
          canvas.width = image.width;
          canvas.height = image.height;
          canvas.getContext("2d")?.putImageData(image, 0, 0);
        }
        draw(nebula, data.sky);
        draw(dust, data.stars);
        worker?.terminate();
      };
      worker.postMessage({
        width: Math.ceil(width * ratio),
        height: Math.ceil(height * ratio),
      });
    };
    const resize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(generate, 250);
    };
    generate();
    window.addEventListener("resize", resize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", resize);
      worker?.terminate();
    };
  }, []);
  return (
    <div className="starfield" aria-hidden="true">
      <canvas ref={sky} />
      <canvas ref={stars} />
    </div>
  );
}
