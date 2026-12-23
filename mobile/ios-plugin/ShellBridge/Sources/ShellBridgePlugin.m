#import <Foundation/Foundation.h>
#import <Capacitor/Capacitor.h>

CAP_PLUGIN(ShellBridgePlugin, "ShellBridge",
    CAP_PLUGIN_METHOD(info, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(probe, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(checkUpdate, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(micSupport, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(micStart, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(micPause, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(micResume, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(micStop, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(micCancel, CAPPluginReturnPromise);
)
