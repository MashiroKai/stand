package nebflow.testsupport

import java.net.{InetSocketAddress, ServerSocket}

/** Ephemeral loopback port helper for hermetic specs (bind port 0, then release). */
object TestPort:

  def free(): Int =
    val ss = new ServerSocket()
    try
      ss.bind(new InetSocketAddress("127.0.0.1", 0))
      ss.getLocalPort
    finally ss.close()
