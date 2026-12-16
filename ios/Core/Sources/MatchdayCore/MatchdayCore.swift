// MatchdayCore: the iOS client's logic, a port of android/core (ADR 0010).
//
// Threading contract (as android/core, ADR 0007 point 3): nothing here is
// thread-safe, and nothing here starts a thread, a Task or a timer. Every call
// and every callback runs on one thread, the scheduler's (the main thread in
// the app). Time moves only through `Scheduler`; I/O only through
// `LiveTransport` and `HttpTransport`. The real adapters (URLSession, the main
// queue, CADisplayLink) come in phase 4B; tests use fakes on virtual time.
