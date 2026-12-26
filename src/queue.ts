// Writes run one after another, so an older one never lands last. While a note waits for its turn,
// newer changes to it replace what is waiting instead of lining up behind it.
//
// Writing a note full of photos blocks the editor for a moment. So the same note rests after a write, nine times as long
// as the write took (2 s at most), and goes earlier once typing stops, another note comes along or flush() is called.
const REST = 9, MAX_REST = 2000, QUIET = 250;

type Job<D> = { doc: D; done: Promise<void>; touched: number; hurry: boolean; wake?: () => void };

export function writeQueue<D extends { id: string }>(save: (doc: D) => Promise<unknown>, failed: (doc: D, e: unknown) => void) {
  let tail: Promise<unknown> = Promise.resolve();
  let last: Job<D> | undefined; // the end of the line, while it still waits
  let wrote = { id: "", end: 0, took: 0 };

  const flush = () => {
    if (!last) return;
    last.hurry = true;
    last.wake?.();
  };
  const rest = async (job: Job<D>) => {
    const until = wrote.id === job.doc.id ? wrote.end + Math.min(wrote.took * REST, MAX_REST) : 0;
    for (;;) {
      const wait = Math.min(until, job.touched + QUIET) - performance.now();
      if (job.hurry || wait <= 0) return;
      await new Promise<void>((ok) => {
        job.wake = ok;
        setTimeout(ok, wait);
      });
    }
  };
  const write = async (job: Job<D>) => {
    await rest(job);
    if (last === job) last = undefined; // from here on a change needs a write of its own
    const start = performance.now();
    try {
      await save(job.doc);
    } finally {
      const end = performance.now();
      wrote = { id: job.doc.id, end, took: end - start };
    }
  };

  return {
    flush,
    // Resolves once this state, or a newer one of the same note, is saved.
    put(doc: D) {
      if (last?.doc.id === doc.id) {
        last.doc = doc;
        last.touched = performance.now();
        return last.done;
      }
      flush();
      const job: Job<D> = { doc, done: Promise.resolve(), touched: performance.now(), hurry: false };
      last = job;
      job.done = tail.then(() => write(job));
      tail = job.done.catch((e) => failed(job.doc, e));
      return job.done;
    },
    // Runs after everything that was put before it.
    run(task: () => Promise<unknown>, onError: (e: unknown) => void) {
      flush();
      last = undefined;
      tail = tail.then(task).catch(onError);
    },
  };
}
