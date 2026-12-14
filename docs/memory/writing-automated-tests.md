# Writing automated tests

The rules for writing tests (lean cases, races, the fourth provider, real runs
and captures, time, jsdom teardown and window-wide state, fixtures) are in `docs/standards/tests.md`; the helpers for
lazy surfaces and dialog focus say on their doc comments when to use them. What follows is how to carry some of them
out, and how to read the failures they prevent.

## Produce another tool's failure for real against a throwaway target

A failure the daemon reads from a tool such as a package manager is captured from a real run, not written from memory
(npm 10 ends a failure with an advice block and a pointer to its log, so "the last line that looks like an error" picks
a fragment that says nothing). Install into a `--prefix` under a temporary directory, made read-only for a permission
failure, and build the fixture from that output with the tool's version beside it.

The daemon's own failures are reproduced the same way, against a real daemon with a throwaway `HOME` or a read-only or
small volume: SQLite reports denied access and a full disk with its own codes and no `(os error N)`, so a remedy keyed on a
daemon failure's code, cause or text cannot be read off the system failure underneath.

## Replay a terminal capture into a real xterm before trusting hand-built rows

An agent that wraps its own text leaves rows xterm does not mark as wrapped, and a session's output is replayed at the
terminal's current width, not the width the program laid it out for. Check what the UI reads from the buffer (links)
against a real capture in a real `@xterm/xterm` `Terminal` at more than one width first.

## Reproduce a race on demand before fixing it

Name which two things happen in which order for the failure, then make it fail on demand by injecting a delay at that
point; keep the delay while checking the fix, or a fix that only moved the timing passes.

## Break the rule a new test is named for

Empty the constant, feed the input the name says is ignored, delete the guard, and confirm this test reports it. Where a
shared fixture stands for a set (variables, payloads, flags), drop each element in turn: an aggregate assertion passes
for elements nothing can see.

## The load proof

Inject the delay before the assertion as a busy loop or `Atomics.wait` on a `SharedArrayBuffer`, never a `setTimeout`:
on a fake clock that never fires, so the test hangs instead of showing anything. Write `--sequence.shuffle=true` with
its value when file filters follow. A shape that has worked for a `packages/ui` test: the file run alone, three copies
of it run at once with `--sequence.shuffle=true --maxWorkers=4`, and a run with the delay.

## `fakeTimers()` fakes animation frames too

It fakes them as sinon's 16 ms frames (`FAKE_FRAME_MS`), so a frame never runs ahead of a 0 ms timer and a
`requestAnimationFrame` stub installed earlier is replaced. A test on `framesAsTimers()` that also fakes the clock does
so with `fakeTimersKeepingFrames()` (`packages/ui/src/test/clock.ts`).

## A `window is not defined` crash names the wrong file

Work a jsdom test left running fires after its file is over and is reported against whichever file was running then; it
does not reproduce when that file is run alone, and the count varies run to run. Look for a test anywhere in the package
that left work running, and judge the fix over repeated full runs (one such leak showed about 3 times in 18), never one
clean run. A "not wrapped in act" warning out of a passing file is the audible half of the same leak. The instrumented
run that hunts these wraps `globalThis.setTimeout`, which a fake clock replaces, so it reports nothing for a test on a
fake clock; such a test is covered only by `fakeTimers()`'s teardown, which fails on any timer left.

## Settle a queued toast before the test ends

HeroUI's toast queue is module-level, so an unmount cannot reach it. Under `fakeTimers()` run `toast.clear()` and
`vi.runOnlyPendingTimers()` together in one `act`, and assert after the unmount that `toast.getQueue().visibleToasts` is
empty (that also covers the queue's own timers). Not `destroy()`, which leaves every toast in `visibleToasts`, and not a
reduced-motion `matchMedia` stub, which stops exercising the path the app runs.
