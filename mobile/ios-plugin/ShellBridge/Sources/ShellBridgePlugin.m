#import <Foundation/Foundation.h>
#import <Capacitor/Capacitor.h>

CAP_PLUGIN(ShellBridgePlugin, "ShellBridge",
    CAP_PLUGIN_METHOD(info, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(probe, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(checkUpdate, CAPPluginReturnPromise);
)
