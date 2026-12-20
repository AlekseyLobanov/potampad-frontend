export function startTimer(duration: number, done: () => void): () => void {
  const deadline = performance.now() + duration;
  let timer: ReturnType<typeof setTimeout>;
  function wait() {
    timer = setTimeout(
      () => {
        if (deadline - performance.now() <= 0) done();
        else wait();
      },
      Math.min(Math.max(0, deadline - performance.now()), 2147483647),
    );
  }
  wait();
  return () => clearTimeout(timer);
}
