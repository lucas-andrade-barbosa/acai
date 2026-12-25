// What Electron cannot ask of macOS, answered once and in words. It opens no sound device, asks for no permission and reads no text.
//   mic    the programs that use a microphone now, one bundle id per line
//   front  whether keys of the keyboard are held, and whether the app may type into the program in front
#import <AppKit/AppKit.h>
#import <CoreAudio/CoreAudio.h>
#include <dlfcn.h>

enum { DONE = 0, USAGE = 2, TOO_OLD = 3, FAILED = 4 };

static AudioObjectPropertyAddress global(AudioObjectPropertySelector what) {
  return (AudioObjectPropertyAddress){ what, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
}

static int mic(void) {
  if (@available(macOS 14.2, *)) {} else return TOO_OLD;
  AudioObjectPropertyAddress list = global(kAudioHardwarePropertyProcessObjectList);
  UInt32 size = 0;
  if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &list, 0, NULL, &size)) return FAILED;
  NSMutableData *ids = [NSMutableData dataWithLength:size];
  if (size && AudioObjectGetPropertyData(kAudioObjectSystemObject, &list, 0, NULL, &size, ids.mutableBytes)) return FAILED;
  const AudioObjectID *id = ids.bytes;
  for (UInt32 i = 0; i < size / sizeof(AudioObjectID); i++) {
    // a program may end between the list and the question
    UInt32 listens = 0, n = sizeof listens;
    AudioObjectPropertyAddress input = global(kAudioProcessPropertyIsRunningInput);
    if (AudioObjectGetPropertyData(id[i], &input, 0, NULL, &n, &listens) || !listens) continue;
    CFStringRef name = NULL;
    n = sizeof name;
    AudioObjectPropertyAddress bundle = global(kAudioProcessPropertyBundleID);
    if (AudioObjectGetPropertyData(id[i], &bundle, 0, NULL, &n, &name) || !name) continue;
    NSString *text = CFBridgingRelease(name);
    if (text.length) puts(text.UTF8String);
  }
  return DONE;
}

/** Since macOS 27.3 the person may allow some programs only, and keys sent to another one are dropped without a word. */
static const char *allowed(void) {
  // looked up by name, so that it also builds with an older SDK
  CFStringRef *target = dlsym(RTLD_DEFAULT, "kAXTrustedCheckOptionTargetBundleIdentifier");
  if (!target) return AXIsProcessTrusted() ? "yes" : "no";
  NSString *front = NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier;
  if (!front) return "unknown";
  return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)@{ (__bridge NSString *)*target: front }) ? "yes" : "no";
}

static int front(void) {
  const NSEventModifierFlags keys = NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagShift;
  // time to let go of the shortcut, whose keys would join the ones that paste
  bool held = true;
  for (int i = 0; i < 30 && (held = (NSEvent.modifierFlags & keys) != 0); i++) usleep(50000);
  printf("%s %s\n", held ? "held" : "free", allowed());
  return DONE;
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc == 2 && !strcmp(argv[1], "mic")) return mic();
    if (argc == 2 && !strcmp(argv[1], "front")) return front();
    return USAGE;
  }
}
