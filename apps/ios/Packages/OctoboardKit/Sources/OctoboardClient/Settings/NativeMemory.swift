import Foundation
import OctoboardProtocol

/// The agents Settings names beside the memory switch, ported from the desktop window's `NativeMemoryNote.tsx`: of the
/// added agents in their order, those that keep a memory of their own (`ProviderInfo.native_memory`), split into those
/// whose memory a session launched while Octoboard's memory is on turns off, and those whose memory it leaves as set,
/// since no launch can turn it off. An agent with no memory of its own, or a value this build does not know, is in
/// neither, and a daemon that predates the field names none.
public enum NativeMemory {
  public static func agents(
    providers: [ControlOutput.ProviderInfo], added: [String]?
  ) -> (turnedOff: [String], kept: [String]) {
    let served = AgentRules.served(providers)
    let listed = AgentRules.listed(added, served).compactMap { id in providers.first { $0.id == id } }
    return (
      listed.filter { $0.nativeMemory == .switchable }.map(\.id),
      listed.filter { $0.nativeMemory == .unswitchable }.map(\.id)
    )
  }
}
