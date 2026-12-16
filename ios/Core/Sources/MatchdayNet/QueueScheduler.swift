import Dispatch
import MatchdayCore

/// Where "the next frame" comes from. The app uses the display's refresh
/// (CADisplayLink, Apple-only, so it lives in the app target); tests and Linux
/// use `QueueFrames`. Called on the core thread; the callback runs there too.
public protocol FrameSource: AnyObject {
  func nextFrame(_ callback: @escaping () -> Void)
}

/// "Next frame" = the core queue's next turn: work already queued runs first.
public final class QueueFrames: FrameSource {
  private let queue: DispatchQueue

  public init(queue: DispatchQueue) { self.queue = queue }

  public func nextFrame(_ callback: @escaping () -> Void) {
    let box = CoreBound(callback)
    queue.async { box.value() }
  }
}

/// The real `Scheduler` (android/core CoroutineScheduler's counterpart):
/// timers with `asyncAfter` on the core queue, frames from a `FrameSource`.
/// A cancel always wins, because cancel and run both happen on the core queue.
public final class QueueScheduler: Scheduler {
  private let queue: DispatchQueue
  private let frames: any FrameSource

  public init(queue: DispatchQueue, frames: any FrameSource) {
    self.queue = queue
    self.frames = frames
  }

  public func schedule(afterMs delayMs: Int, _ task: @escaping () -> Void) -> Cancel {
    let flag = CancelFlag()
    let box = CoreBound(task)
    queue.asyncAfter(deadline: .now() + .milliseconds(max(0, delayMs))) {
      if !flag.cancelled { box.value() }
    }
    return Cancel { flag.cancelled = true }
  }

  public func frame(_ task: @escaping () -> Void) -> Cancel {
    let flag = CancelFlag()
    frames.nextFrame {
      if !flag.cancelled { task() }
    }
    return Cancel { flag.cancelled = true }
  }
}

/// Set and read only on the core thread (see `CoreBound`).
private final class CancelFlag: @unchecked Sendable {
  var cancelled = false
}
