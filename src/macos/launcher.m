#import <Cocoa/Cocoa.h>

// A Finder entry point for this workspace. OpenDesign supervises the actual windows.
int main(void) {
  @autoreleasepool {
    NSURL *root = NSBundle.mainBundle.bundleURL.URLByDeletingLastPathComponent;
    NSURL *entry = [root URLByAppendingPathComponent:@"Open House.command"];
    NSTask *task = [NSTask new];
    task.executableURL = entry;
    task.currentDirectoryURL = root;
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;
    task.standardError = pipe;
    task.standardInput = [NSFileHandle fileHandleWithNullDevice];
    NSError *error = nil;
    NSString *detail = nil;
    if ([task launchAndReturnError:&error]) {
      NSData *output = [pipe.fileHandleForReading readDataToEndOfFile];
      [task waitUntilExit];
      if (task.terminationStatus == 0) return 0;
      detail = [[NSString alloc] initWithData:output encoding:NSUTF8StringEncoding];
    } else {
      detail = error.localizedDescription;
    }
    [NSApplication sharedApplication];
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Open House 无法启动";
    alert.informativeText = [NSString stringWithFormat:@"请保留启动器与 open-house 工程的相对位置。\n\n%@", detail ?: @""];
    [alert runModal];
    return 1;
  }
}
