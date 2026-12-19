package space.mystand.mobile;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    // Shell bridge (host bridge) — registered before super.onCreate per Capacitor 7 docs.
    registerPlugin(ShellBridgePlugin.class);
    super.onCreate(savedInstanceState);
  }
}
