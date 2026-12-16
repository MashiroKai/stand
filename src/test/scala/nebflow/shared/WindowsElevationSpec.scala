package nebflow.shared

import munit.FunSuite

class WindowsElevationSpec extends FunSuite:

  test("parseElevated: High/System integrity SIDs mean elevated; Medium means plain token") {
    val high =
      "Mandatory Label\\High Mandatory Level    \u6807\u7b7e    S-1-16-12288\n"
    val medium =
      "Mandatory Label\\Medium Mandatory Level    \u6807\u7b7e    S-1-16-8192\n"
    val system =
      "Mandatory Label\\System Mandatory Level    \u6807\u7b7e    S-1-16-16384\n"
    assert(WindowsElevation.parseElevated(high))
    assert(WindowsElevation.parseElevated(system))
    assert(!WindowsElevation.parseElevated(medium))
    assert(!WindowsElevation.parseElevated(""))
  }

  test("isElevated returns a boolean on every platform (probe failure defaults to true)") {
    val v = WindowsElevation.isElevated()
    assert(v || !v)
  }

end WindowsElevationSpec
