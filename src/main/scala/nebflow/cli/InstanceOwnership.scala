package nebflow.cli

import cats.effect.IO
import nebflow.shared.{InstanceRegistration, PathUtil}

/**
 * CLI entry point for registered instance ownership (#5388). The port/pid of the
 * update / restart target come from the root's own registrations — never from
 * inherited `STAND_GATEWAY_PORT` / `STAND_HOST_PID`.
 */
object InstanceOwnership:

  val defaultProbe: InstanceRegistration.Probe =
    InstanceRegistration.Probe(
      readPid = InstanceRegistration.readPidFile,
      readMetaPid = InstanceRegistration.readMetaPidFile,
      readLockPid = InstanceRegistration.readLockPid,
      readConfigPort = InstanceRegistration.readConfigPort,
      isAlive = ProcessManager.isRunning,
      isStandEngine = ProcessManager.isStandEngineCommandLine,
      cmdLine = ProcessManager.readCommandLine,
      listeningPorts = StopSupport.pidListeningPorts
    )

  def resolve(
    machineRoot: os.Path = PathUtil.machineRoot,
    dataRoot: os.Path = PathUtil.dataRoot,
    env: Map[String, String] = sys.env,
    probe: InstanceRegistration.Probe = defaultProbe
  ): Either[String, InstanceRegistration.Resolved] =
    InstanceRegistration.resolve(machineRoot, dataRoot, env, probe)

  def resolveIO(
    machineRoot: os.Path = PathUtil.machineRoot,
    dataRoot: os.Path = PathUtil.dataRoot,
    env: Map[String, String] = sys.env,
    probe: InstanceRegistration.Probe = defaultProbe
  ): IO[Either[String, InstanceRegistration.Resolved]] =
    IO.blocking(resolve(machineRoot, dataRoot, env, probe))

  def logWarnings(dataRoot: os.Path, warnings: List[String]): IO[Unit] =
    IO.blocking(InstanceRegistration.appendWarningsLog(dataRoot, warnings))

end InstanceOwnership
