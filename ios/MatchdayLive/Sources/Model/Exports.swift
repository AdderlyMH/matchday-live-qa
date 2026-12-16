// The app module re-exports the two package modules, so its unit tests (hosted
// in the app, MatchdayLiveTests) use the app's one copy of MatchdayCore and
// MatchdayNet instead of linking a second static copy (ios/project.yml).
@_exported import MatchdayCore
@_exported import MatchdayNet
