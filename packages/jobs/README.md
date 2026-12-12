```ts
// R: Result (final return value of done)
// H: Handoff (early return value on yield; defaults to R)

abstract class Job<R = void, H = R> {
  readonly parent: Job<any, any> | undefined;
  readonly children: ReadonlySet<Job<any, any>>; // live read-only view of child Jobs
  readonly releaseSignal: AbortSignal;
  readonly abortSignal: AbortSignal;
  readonly foreground: Promise<R | H>; // resolves on yield() or completion
  readonly done: Promise<R>; // resolves when this Job and its non-detached subtree finish
  protected abstract run(ctx: JobContext<H>): Promise<R>; // subclasses define custom input/output via their own constructors and methods
  spawn<J extends Job<any, any>>(job: J): J; // attaches and starts a child Job instance
  detach(target?: Job<any, any>): void; // detaches from current parent and attaches to target ancestor (defaults to root Job)
  release(reason?: unknown): Promise<R | H>; // triggers releaseSignal and propagates downward
  abort(reason?: unknown): Promise<R>; // triggers abortSignal and cascades termination to subtree
}

class JobService {
  readonly root: Job<void>; // root Job owned by this DI service, hosting the entire job tree
  spawn<J extends Job<any, any>>(job: J): J; // starts a job under the service's root Job
}

interface JobContext<H = unknown> {
  readonly releaseSignal: AbortSignal; // caller stops waiting (steer, deadline, background handoff) without killing work
  readonly abortSignal: AbortSignal; // hard termination signal, cascading to non-detached child Jobs
  yield(handoff: H): void; // yields foreground control (foreground resolves immediately) while the Job continues in the background
  spawn<J extends Job<any, any>>(job: J): J;
  detach(target?: Job<any, any>): void;
}
```
