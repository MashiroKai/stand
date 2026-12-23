#!/usr/bin/env python3
# make-xcodeproj.py — B-7 桌面打包形态：生成 StandKit.xcodeproj（零第三方依赖，
# python3 stdlib；确定性 UUID = 相对路径 md5，重跑 diff 稳定）。
#
# 为什么生成器而非提交 pbxproj：工程文件由脚本从 SPM 包结构派生（源文件清单、
# 包产品），提交生成物会随每次结构变动产生 pbxproj 合并噪声；脚本一次生成、
# 可复现、可评审（B 系列既有「脚本化」纪律，如 B-5 重签循环）。
#
# 形态：
#   app target StandKitDesktop（macOS 14+，bundle space.mystand.desktop）直编
#   Sources/StandKitDesktop/*.swift（当前仅 DesktopApp.swift @main 壳），
#   经 XCLocalSwiftPackageReference 包裹本地 SPM 包并链接 StandKitCore/StandKitUI
#   两个包产品（库产品入 Frameworks 相；包内 executableTarget 不被引用不构建，
#   与 @main 无符号冲突）。Info.plist/entitlements 用 native/macos/app/ 静态文件。
#
# 签名默认 ad-hoc（CODE_SIGN_IDENTITY = "-" + hardened runtime + entitlements）；
# Developer ID 签名/公证需作者证书面（登记 README NOT-RUN）。
#
# 用法:
#   python3 make-xcodeproj.py [out-dir]              # 默认 <repo>/native/macos/project
#   python3 make-xcodeproj.py --sparkle [out-dir]    # 额外挂 Sparkle 远程包引用
#                                                    # （前置：Mac 可达 github 或本地
#                                                    #  Sparkle 包缓存；无网 resolve 失败）
import argparse
import hashlib
import sys
from pathlib import Path


def uid(seed: str) -> str:
    """确定性 24-hex 大写 ID（同输入恒同输出 → 生成物 diff 稳定）。"""
    return hashlib.md5(seed.encode()).hexdigest()[:24].upper()


def esc(s: str) -> str:
    return '"' + s.replace('\\', '\\\\').replace('"', '\\"') + '"'


def main() -> int:
    here = Path(__file__).resolve().parent          # native/macos/scripts
    macos_root = here.parent                        # native/macos
    default_out = macos_root / "project"
    ap = argparse.ArgumentParser(description="generate StandKit.xcodeproj (B-7)")
    ap.add_argument("out", nargs="?", default=str(default_out))
    ap.add_argument("--sparkle", action="store_true",
                    help="add remote Sparkle package reference (needs network/cache)")
    args = ap.parse_args()

    pkg = (macos_root / ".." / "ios" / "StandKit").resolve()
    shell_dir = pkg / "Sources" / "StandKitDesktop"
    if not (pkg / "Package.swift").is_file() or not shell_dir.is_dir():
        print(f"StandKit SPM package not found under {pkg}", file=sys.stderr)
        return 2
    sources = sorted(p.name for p in shell_dir.glob("*.swift"))
    if not sources:
        print(f"no Swift sources in {shell_dir}", file=sys.stderr)
        return 2

    out_dir = Path(args.out).resolve()
    proj = out_dir / "StandKit.xcodeproj"
    proj.mkdir(parents=True, exist_ok=True)

    # ---- 确定性 ID ----
    ID_PROJECT = uid("project")
    ID_TARGET = uid("target:StandKitDesktop")
    ID_APPFREF = uid("fileref:product:StandKitDesktop.app")
    ID_CFG_LIST_PROJECT = uid("cfglist:project")
    ID_CFG_LIST_TARGET = uid("cfglist:target")
    ID_CFG_PROJECT_DEBUG = uid("cfg:project:Debug")
    ID_CFG_PROJECT_RELEASE = uid("cfg:project:Release")
    ID_CFG_TARGET_DEBUG = uid("cfg:target:Debug")
    ID_CFG_TARGET_RELEASE = uid("cfg:target:Release")
    ID_SRC_PHASE = uid("phase:sources")
    ID_FRM_PHASE = uid("phase:frameworks")
    ID_RES_PHASE = uid("phase:resources")
    ID_GRP_MAIN = uid("group:main")
    ID_GRP_PRODUCTS = uid("group:products")
    ID_GRP_APP = uid("group:app")
    ID_GRP_SHELL = uid("group:shell")
    ID_GRP_FRM = uid("group:frameworks")
    ID_GRP_PKGS = uid("group:packages")
    ID_PKG_REF = uid("package:local:StandKit")
    ID_DEP_CORE = uid("proddep:StandKitCore")
    ID_DEP_UI = uid("proddep:StandKitUI")
    ID_BF_CORE = uid("buildfile:StandKitCore")
    ID_BF_UI = uid("buildfile:StandKitUI")
    INFO_PLIST_REF = uid("fileref:Info.plist")
    ENTITLE_REF = uid("fileref:entitlements")
    SHELL_BF = {name: uid(f"buildfile:{name}") for name in sources}
    SHELL_FR = {name: uid(f"fileref:{name}") for name in sources}
    # Sparkle（--sparkle）：远程包引用 + 产品依赖
    ID_PKG_SPARKLE = uid("package:remote:Sparkle")
    ID_DEP_SPARKLE = uid("proddep:Sparkle")
    ID_BF_SPARKLE = uid("buildfile:Sparkle")

    shell_entries = "\n".join(
        f"\t\t\t\t{SHELL_BF[n]} /* {n} in Sources */ = {{isa = PBXBuildFile; fileRef = {SHELL_FR[n]} /* {n} }};"
        for n in sources)
    shell_filerefs = "\n".join(
        f"\t\t\t{SHELL_FR[n]} /* {n} */ = {{isa = PBXFileReference; explicitFileType = sourcecode.swift; "
        f"fileEncoding = 4; path = {n}; sourceTree = \"<group>\"; }};"
        for n in sources)
    shell_group_children = ",\n".join(f"\t\t\t\t{SHELL_FR[n]} /* {n} */" for n in sources)

    sparkle_pkg_ref = ""
    sparkle_dep = ""
    sparkle_bf = ""
    sparkle_proj_pkg = ""
    sparkle_grp_pkg = ""
    sparkle_target_dep = ""
    sparkle_frm = ""
    if args.sparkle:
        sparkle_pkg_ref = f"\n\t\t{ID_PKG_SPARKLE} /* XCRemoteSwiftPackageReference \"Sparkle\" */ = {{\n\t\t\tisa = XCRemoteSwiftPackageReference;\n\t\t\trepositoryURL = \"https://github.com/sparkle-project/Sparkle\";\n\t\t\trequirement = {{\n\t\t\t\tkind = upToNextMajorVersion;\n\t\t\t\tminimumVersion = 2.7.0;\n\t\t\t}};\n\t\t}};"
        sparkle_dep = f"\n\t\t{ID_DEP_SPARKLE} /* Sparkle */ = {{\n\t\t\tisa = XCSwiftPackageProductDependency;\n\t\t\tproductName = Sparkle;\n\t\t}};"
        sparkle_bf = f"\n\t\t{ID_BF_SPARKLE} /* Sparkle in Frameworks */ = {{isa = PBXBuildFile; productRef = {ID_DEP_SPARKLE} /* Sparkle */; }};"
        sparkle_proj_pkg = f"\n\t\t\t\t{ID_PKG_SPARKLE} /* XCRemoteSwiftPackageReference \"Sparkle\" */,"
        sparkle_grp_pkg = f",\n\t\t\t\t{ID_PKG_SPARKLE} /* XCRemoteSwiftPackageReference \"Sparkle\" */"
        sparkle_target_dep = f",\n\t\t\t\t{ID_DEP_SPARKLE} /* Sparkle */"
        sparkle_frm = f"\n\t\t\t\t{ID_BF_SPARKLE} /* Sparkle in Frameworks */,"

    pbxproj = f"""// !$*UTF8*$!
{{
\tarchiveVersion = 1;
\tclasses = {{
\t}};
\tobjectVersion = 56;
\tobjects = {{

/* Begin PBXBuildFile section */
{shell_entries}
\t\t{ID_BF_CORE} /* StandKitCore in Frameworks */ = {{isa = PBXBuildFile; productRef = {ID_DEP_CORE} /* StandKitCore */; }};
\t\t{ID_BF_UI} /* StandKitUI in Frameworks */ = {{isa = PBXBuildFile; productRef = {ID_DEP_UI} /* StandKitUI */; }};{sparkle_bf}
/* End PBXBuildFile section */

/* Begin PBXFileReference section */
\t\t{ID_APPFREF} /* StandKitDesktop.app */ = {{isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = StandKitDesktop.app; sourceTree = BUILT_PRODUCTS_DIR; }};
\t\t{INFO_PLIST_REF} /* Info.plist */ = {{isa = PBXFileReference; explicitFileType = text.plist.xml; fileEncoding = 4; path = Info.plist; sourceTree = "<group>"; }};
\t\t{ENTITLE_REF} /* StandKitDesktop.entitlements */ = {{isa = PBXFileReference; explicitFileType = text.plist.xml; fileEncoding = 4; path = StandKitDesktop.entitlements; sourceTree = "<group>"; }};
{shell_filerefs}
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
\t\t{ID_FRM_PHASE} /* Frameworks */ = {{
\t\t\tisa = PBXFrameworksBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t\t{ID_BF_CORE} /* StandKitCore in Frameworks */,
\t\t\t\t{ID_BF_UI} /* StandKitUI in Frameworks */,{sparkle_frm}
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t}};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
\t\t{ID_GRP_MAIN} = {{
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\t{ID_GRP_PRODUCTS} /* Products */,
\t\t\t\t{ID_GRP_APP} /* App */,
\t\t\t\t{ID_GRP_SHELL} /* Desktop Shell */,
\t\t\t\t{ID_GRP_FRM} /* Frameworks */,
\t\t\t\t{ID_GRP_PKGS} /* Packages */,
\t\t\t);
\t\t\tsourceTree = "<group>";
\t\t}};
\t\t{ID_GRP_PRODUCTS} /* Products */ = {{
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\t{ID_APPFREF} /* StandKitDesktop.app */,
\t\t\t);
\t\t\tname = Products;
\t\t\tsourceTree = "<group>";
\t\t}};
\t\t{ID_GRP_APP} /* App */ = {{
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\t{INFO_PLIST_REF} /* Info.plist */,
\t\t\t\t{ENTITLE_REF} /* StandKitDesktop.entitlements */,
\t\t\t);
\t\t\tpath = ../app;
\t\t\tsourceTree = "<group>";
\t\t}};
\t\t{ID_GRP_SHELL} /* Desktop Shell */ = {{
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
{shell_group_children}
\t\t\t);
\t\t\tpath = ../../ios/StandKit/Sources/StandKitDesktop;
\t\t\tsourceTree = "<group>";
\t\t}};
\t\t{ID_GRP_FRM} /* Frameworks */ = {{
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t);
\t\t\tname = Frameworks;
\t\t\tsourceTree = "<group>";
\t\t}};
\t\t{ID_GRP_PKGS} /* Packages */ = {{
\t\t\tisa = PBXGroup;
\t\t\tchildren = (
\t\t\t\t{ID_PKG_REF} /* XCLocalSwiftPackageReference "StandKit" */{sparkle_grp_pkg}
\t\t\t);
\t\t\tname = Packages;
\t\t\tsourceTree = "<group>";
\t\t}};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
\t\t{ID_TARGET} /* StandKitDesktop */ = {{
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = {ID_CFG_LIST_TARGET} /* Build configuration list for PBXNativeTarget "StandKitDesktop" */;
\t\t\tbuildPhases = (
\t\t\t\t{ID_SRC_PHASE} /* Sources */,
\t\t\t\t{ID_FRM_PHASE} /* Frameworks */,
\t\t\t\t{ID_RES_PHASE} /* Resources */,
\t\t\t);
\t\t\tbuildRules = (
\t\t\t);
\t\t\tdependencies = (
\t\t\t);
\t\t\tname = StandKitDesktop;
\t\t\tpackageProductDependencies = (
\t\t\t\t{ID_DEP_CORE} /* StandKitCore */,
\t\t\t\t{ID_DEP_UI} /* StandKitUI */{sparkle_target_dep}
\t\t\t);
\t\t\tproductName = StandKitDesktop;
\t\t\tproductReference = {ID_APPFREF} /* StandKitDesktop.app */;
\t\t\tproductType = "com.apple.product-type.application";
\t\t}};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
\t\t{ID_PROJECT} /* Project object */ = {{
\t\t\tisa = PBXProject;
\t\t\tattributes = {{
\t\t\t\tBuildIndependentTargetsInParallel = 1;
\t\t\t\tLastSwiftUpdateCheck = 1620;
\t\t\t\tLastUpgradeCheck = 1620;
\t\t\t\tTargetAttributes = {{
\t\t\t\t\t{ID_TARGET} = {{
\t\t\t\t\t\tCreatedOnToolsVersion = 27.3;
\t\t\t\t\t}};
\t\t\t\t}};
\t\t\t}};
\t\t\tbuildConfigurationList = {ID_CFG_LIST_PROJECT} /* Build configuration list for PBXProject "StandKit" */;
\t\t\tdevelopmentRegion = "zh-CN";
\t\t\thasScannedForEncodings = 0;
\t\t\tknownRegions = (
\t\t\t\t"zh-CN",
\t\t\t);
\t\t\tmainGroup = {ID_GRP_MAIN};
\t\t\tpackages = (
\t\t\t\t{ID_PKG_REF} /* XCLocalSwiftPackageReference "StandKit" */,{sparkle_proj_pkg}
\t\t\t);
\t\t\tproductRefGroup = {ID_GRP_PRODUCTS} /* Products */;
\t\t\tprojectDirPath = "";
\t\t\tprojectRoot = "";
\t\t\ttargets = (
\t\t\t\t{ID_TARGET} /* StandKitDesktop */,
\t\t\t);
\t\t}};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
\t\t{ID_RES_PHASE} /* Resources */ = {{
\t\t\tisa = PBXResourcesBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t}};
/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
\t\t{ID_SRC_PHASE} /* Sources */ = {{
\t\t\tisa = PBXSourcesBuildPhase;
\t\t\tbuildActionMask = 2147483647;
\t\t\tfiles = (
{chr(10).join('\t\t\t\t' + SHELL_BF[n] + ' /* ' + n + ' in Sources */,' for n in sources)}
\t\t\t);
\t\t\trunOnlyForDeploymentPostprocessing = 0;
\t\t}};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
\t\t{ID_CFG_PROJECT_DEBUG} /* Debug */ = {{
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {{
\t\t\t\tALWAYS_SEARCH_USER_PATHS = NO;
\t\t\t\tCLANG_ENABLE_MODULES = YES;
\t\t\t\tCLANG_ENABLE_OBJC_ARC = YES;
\t\t\t\tCOPY_PHASE_STRIP = NO;
\t\t\t\tDEBUG_INFORMATION_FORMAT = dwarf;
\t\t\t\tENABLE_TESTABILITY = YES;
\t\t\t\tGCC_OPTIMIZATION_LEVEL = 0;
\t\t\t\tGCC_PREPROCESSOR_DEFINITIONS = (
\t\t\t\t\t"DEBUG=1",
\t\t\t\t\t"$(inherited)",
\t\t\t\t);
\t\t\t\tMACOSX_DEPLOYMENT_TARGET = 14.0;
\t\t\t\tONLY_ACTIVE_ARCH = YES;
\t\t\t\tSDKROOT = macosx;
\t\t\t\tSWIFT_ACTIVE_COMPILATION_CONDITIONS = DEBUG;
\t\t\t\tSWIFT_OPTIMIZATION_LEVEL = "-Onone";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t}};
\t\t\tname = Debug;
\t\t}};
\t\t{ID_CFG_PROJECT_RELEASE} /* Release */ = {{
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {{
\t\t\t\tALWAYS_SEARCH_USER_PATHS = NO;
\t\t\t\tCLANG_ENABLE_MODULES = YES;
\t\t\t\tCLANG_ENABLE_OBJC_ARC = YES;
\t\t\t\tDEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";
\t\t\t\tENABLE_NS_ASSERTIONS = NO;
\t\t\t\tMACOSX_DEPLOYMENT_TARGET = 14.0;
\t\t\t\tSDKROOT = macosx;
\t\t\t\tSWIFT_COMPILATION_MODE = wholemodule;
\t\t\t\tSWIFT_OPTIMIZATION_LEVEL = "-O";
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t\tVALIDATE_PRODUCT = YES;
\t\t\t}};
\t\t\tname = Release;
\t\t}};
\t\t{ID_CFG_TARGET_DEBUG} /* Debug */ = {{
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {{
\t\t\t\tCODE_SIGN_ENTITLEMENTS = ../app/StandKitDesktop.entitlements;
\t\t\t\tCODE_SIGN_IDENTITY = "-";
\t\t\t\tCODE_SIGN_STYLE = Manual;
\t\t\t\tCOMBINE_HIDPI_IMAGES = YES;
\t\t\t\tCURRENT_PROJECT_VERSION = 1;
\t\t\t\tDEVELOPMENT_TEAM = "";
\t\t\t\tENABLE_HARDENED_RUNTIME = YES;
\t\t\t\tGENERATE_INFOPLIST_FILE = NO;
\t\t\t\tINFOPLIST_FILE = ../app/Info.plist;
\t\t\t\tLD_RUNPATH_SEARCH_PATHS = (
\t\t\t\t\t"$(inherited)",
\t\t\t\t\t"@executable_path/../Frameworks",
\t\t\t\t);
\t\t\t\tMARKETING_VERSION = 0.1.0;
\t\t\t\tOTHER_LDFLAGS = "-lsqlite3";
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = space.mystand.desktop;
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSWIFT_EMIT_LOC_STRINGS = NO;
\t\t\t}};
\t\t\tname = Debug;
\t\t}};
\t\t{ID_CFG_TARGET_RELEASE} /* Release */ = {{
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {{
\t\t\t\tCODE_SIGN_ENTITLEMENTS = ../app/StandKitDesktop.entitlements;
\t\t\t\tCODE_SIGN_IDENTITY = "-";
\t\t\t\tCODE_SIGN_STYLE = Manual;
\t\t\t\tCOMBINE_HIDPI_IMAGES = YES;
\t\t\t\tCURRENT_PROJECT_VERSION = 1;
\t\t\t\tDEVELOPMENT_TEAM = "";
\t\t\t\tENABLE_HARDENED_RUNTIME = YES;
\t\t\t\tGENERATE_INFOPLIST_FILE = NO;
\t\t\t\tINFOPLIST_FILE = ../app/Info.plist;
\t\t\t\tLD_RUNPATH_SEARCH_PATHS = (
\t\t\t\t\t"$(inherited)",
\t\t\t\t\t"@executable_path/../Frameworks",
\t\t\t\t);
\t\t\t\tMARKETING_VERSION = 0.1.0;
\t\t\t\tOTHER_LDFLAGS = "-lsqlite3";
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = space.mystand.desktop;
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSWIFT_EMIT_LOC_STRINGS = NO;
\t\t\t}};
\t\t\tname = Release;
\t\t}};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
\t\t{ID_CFG_LIST_PROJECT} /* Build configuration list for PBXProject "StandKit" */ = {{
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\t{ID_CFG_PROJECT_DEBUG} /* Debug */,
\t\t\t\t{ID_CFG_PROJECT_RELEASE} /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t}};
\t\t{ID_CFG_LIST_TARGET} /* Build configuration list for PBXNativeTarget "StandKitDesktop" */ = {{
\t\t\tisa = XCConfigurationList;
\t\t\tbuildConfigurations = (
\t\t\t\t{ID_CFG_TARGET_DEBUG} /* Debug */,
\t\t\t\t{ID_CFG_TARGET_RELEASE} /* Release */,
\t\t\t);
\t\t\tdefaultConfigurationIsVisible = 0;
\t\t\tdefaultConfigurationName = Release;
\t\t}};
/* End XCConfigurationList section */

/* Begin XCLocalSwiftPackageReference section */
\t\t{ID_PKG_REF} /* XCLocalSwiftPackageReference "StandKit" */ = {{
\t\t\tisa = XCLocalSwiftPackageReference;
\t\t\trelativePath = ../../ios/StandKit;
\t\t}};{sparkle_pkg_ref}
/* End XCLocalSwiftPackageReference section */

/* Begin XCSwiftPackageProductDependency section */
\t\t{ID_DEP_CORE} /* StandKitCore */ = {{
\t\t\tisa = XCSwiftPackageProductDependency;
\t\t\tpackage = {ID_PKG_REF} /* XCLocalSwiftPackageReference "StandKit" */;
\t\t\tproductName = StandKitCore;
\t\t}};
\t\t{ID_DEP_UI} /* StandKitUI */ = {{
\t\t\tisa = XCSwiftPackageProductDependency;
\t\t\tpackage = {ID_PKG_REF} /* XCLocalSwiftPackageReference "StandKit" */;
\t\t\tproductName = StandKitUI;
\t\t}};{sparkle_dep}
/* End XCSwiftPackageProductDependency section */
\t}};
\trootObject = {ID_PROJECT} /* Project object */;
}}
"""
    (proj / "project.pbxproj").write_text(pbxproj, encoding="utf-8")

    ws = proj / "project.xcworkspace"
    ws.mkdir(exist_ok=True)
    (ws / "contents.xcworkspacedata").write_text(
        '{\n  self = {\n    overrides = {\n    };\n  };\n}\n', encoding="utf-8")

    scheme_dir = proj / "xcshareddata" / "xcschemes"
    scheme_dir.mkdir(parents=True, exist_ok=True)
    blueprint = (f'\t\t\t<BuildableReference\n'
                 f'\t\t\t\tBuildableIdentifier = "primary"\n'
                 f'\t\t\t\tBlueprintIdentifier = "{ID_TARGET}"\n'
                 f'\t\t\t\tBuildableName = "StandKitDesktop.app"\n'
                 f'\t\t\t\tBlueprintName = "StandKitDesktop"\n'
                 f'\t\t\t\tReferencedContainer = "container:StandKit.xcodeproj">\n'
                 f'\t\t\t</BuildableReference>')
    scheme = f"""<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "1620"
   version = "1.7">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
{blueprint}
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES"
      shouldAutocreateTestPlan = "YES">
   </TestAction>
   <LaunchAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      launchStyle = "0"
      useCustomWorkingDirectory = "NO"
      ignoresPersistentStateOnLaunch = "NO"
      debugDocumentVersioning = "YES"
      debugServiceExtension = "internal"
      allowLocationSimulation = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
{blueprint}
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction
      buildConfiguration = "Release"
      shouldUseLaunchSchemeArgsEnv = "YES"
      savedToolIdentifier = ""
      useCustomWorkingDirectory = "NO"
      debugDocumentVersioning = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
{blueprint}
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction
      buildConfiguration = "Debug">
   </AnalyzeAction>
   <ArchiveAction
      buildConfiguration = "Release"
      revealArchiveInOrganizer = "YES">
   </ArchiveAction>
</Scheme>
"""
    (scheme_dir / "StandKitDesktop.xcscheme").write_text(scheme, encoding="utf-8")
    print(f"B7XCODEPROJ {proj}")
    print(f"sources: {', '.join(sources)}")
    if args.sparkle:
        print("sparkle: remote package reference added (resolve needs network/cache)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
