// `matchday-source-rules names <UI test sources> <scenarios dir>` or
// `matchday-source-rules sleeps <dir>...` (MatchdayTestKit.SourceRules).
// Run with `npm run ios:ui:check`; CI runs it in the ios-core job.
import Foundation
import MatchdayTestKit

exit(SourceRules.run(Array(CommandLine.arguments.dropFirst())) { print($0) })
