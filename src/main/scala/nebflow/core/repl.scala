package nebflow.core

import nebflow.actor.RootAgentIdentity
import nebflow.shared.*

object Repl:

  def loadSystemPrompt(): String =
    // Built-in root prompt comes from code (BuiltinAgents); disk system.md is a
    // stale legacy file for that name and must never override the code prompt.
    nebflow.core.entity.BuiltinAgents
      .entry(RootAgentIdentity.Name)
      .map(_.systemPrompt)
      .filter(_.nonEmpty)
      .getOrElse {
        val path = PathUtil.dataRoot / "agents" / RootAgentIdentity.Name / "system.md"
        if os.exists(path) then os.read(path) else ""
      }
end Repl
