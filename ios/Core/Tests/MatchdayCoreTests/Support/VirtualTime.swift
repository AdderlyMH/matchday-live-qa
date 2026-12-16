@testable import MatchdayCore

/// The scheduler of every test: virtual time that moves only when the test
/// moves it, and frames that come only when the test paints one. Nothing
/// waits on real time (CLAUDE.md rule 4).
///
/// It plays the part of android/core's `VirtualTime` (runTest's dispatcher,
/// `ManualFrames` and `RecordingScheduler` in one): timers made with
/// `schedule` are recorded, so tests can check backoff delays and pending
/// timers; answers from fake HTTP arrive through `post`, which is not a timer
/// and is not recorded (as kotlinx's `launch` was not).
final class VirtualTime: Scheduler {
  private struct Entry {
    let id: Int
    let due: Int
    /// The delay asked for, for timers made with `schedule`; nil for `post`.
    let delay: Int?
    let task: () -> Void
  }

  private(set) var nowMs = 0
  private var queue: [Entry] = []
  private var frames: [(id: Int, task: () -> Void)] = []
  private var nextId = 0

  /// Every timer delay ever requested, in order.
  private(set) var history: [Int] = []

  /// Delays of the timers still waiting to run, oldest first.
  var delays: [Int] { queue.compactMap(\.delay) }

  /// Timers still waiting to run (not counting posted answers).
  var pending: Int { delays.count }

  /// Frames requested and not painted yet (after running everything due now).
  var pendingFrames: Int {
    run()
    return frames.count
  }

  func schedule(afterMs delayMs: Int, _ task: @escaping () -> Void) -> Cancel {
    history.append(delayMs)
    return enqueue(due: nowMs + delayMs, delay: delayMs, task)
  }

  func frame(_ task: @escaping () -> Void) -> Cancel {
    nextId += 1
    let id = nextId
    frames.append((id, task))
    return Cancel { [weak self] in self?.frames.removeAll { $0.id == id } }
  }

  /// Runs [task] at the next `run()`, like an answer that comes back on the
  /// scheduler's thread. Not a timer: not recorded.
  func post(_ task: @escaping () -> Void) {
    _ = enqueue(due: nowMs, delay: nil, task)
  }

  /// Runs everything due now (no time passes), including work queued while running.
  func run() {
    while let next = takeEarliest(dueBy: nowMs) { next.task() }
  }

  /// Moves virtual time forward by [ms] and runs everything due up to and at the new time.
  func advance(_ ms: Int) {
    let target = nowMs + ms
    while let next = takeEarliest(dueBy: target) {
      nowMs = max(nowMs, next.due)
      next.task()
    }
    nowMs = target
    run()
  }

  /// Paints one frame: every frame task requested so far runs. Returns how many ran.
  @discardableResult
  func paint() -> Int {
    run()
    let due = frames
    frames.removeAll()
    for frame in due { frame.task() }
    run()
    return due.count
  }

  private func enqueue(due: Int, delay: Int?, _ task: @escaping () -> Void) -> Cancel {
    nextId += 1
    let id = nextId
    queue.append(Entry(id: id, due: due, delay: delay, task: task))
    return Cancel { [weak self] in self?.queue.removeAll { $0.id == id } }
  }

  /// The entry due first (ties: the one queued first), removed from the queue.
  private func takeEarliest(dueBy limit: Int) -> Entry? {
    var best: Int?
    for (index, entry) in queue.enumerated() where entry.due <= limit {
      if let b = best {
        let current = queue[b]
        if entry.due < current.due || (entry.due == current.due && entry.id < current.id) { best = index }
      } else {
        best = index
      }
    }
    guard let index = best else { return nil }
    return queue.remove(at: index)
  }
}
