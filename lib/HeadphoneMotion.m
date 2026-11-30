// Build from lib/ with:
// xcrun clang -O2 -fobjc-arc -arch arm64 -arch x86_64 -mmacosx-version-min=14.0 -framework Foundation -framework CoreMotion HeadphoneMotion.m -o HeadphoneMotion.app/Contents/MacOS/HeadphoneMotion
// codesign --force --sign - --timestamp=none HeadphoneMotion.app
#import <CoreMotion/CoreMotion.h>
#import <Foundation/Foundation.h>
#import <poll.h>
#import <unistd.h>
#import <sys/socket.h>
#import <sys/un.h>

static BOOL denied(void) {
    CMAuthorizationStatus s = CMHeadphoneMotionManager.authorizationStatus;
    return s == CMAuthorizationStatusDenied || s == CMAuthorizationStatusRestricted;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3 || (strcmp(argv[1], "acceleration") && strcmp(argv[1], "rotation"))) return 2;
        // Launch Services gives this app its own privacy identity. Send results
        // back over the private socket belonging to this CLI invocation.
        struct sockaddr_un address = {.sun_family = AF_UNIX};
        if (strlcpy(address.sun_path, argv[2], sizeof(address.sun_path)) >= sizeof(address.sun_path)) return 2;
        int fd = socket(AF_UNIX, SOCK_STREAM, 0);
        if (fd < 0 || connect(fd, (struct sockaddr *)&address, sizeof(address))) return 2;
        if (dup2(fd, STDOUT_FILENO) < 0) return 2;
        close(fd);
        BOOL acceleration = !strcmp(argv[1], "acceleration");
        if (denied()) {
            fputs("error Motion access is disabled in System Settings > Privacy & Security > Motion & Fitness.\n", stdout);
            return 1;
        }
        CMHeadphoneMotionManager *manager = [CMHeadphoneMotionManager new];
        if (!manager.deviceMotionAvailable) {
            fputs("error Connect and wear motion-capable AirPods or Beats headphones.\n", stdout);
            return 1;
        }
        __block BOOL failed = NO;
        __block double lastSample = NSProcessInfo.processInfo.systemUptime;
        // Run the callbacks on this run loop so connect/disconnect errors and
        // readings are ordered. userAcceleration already excludes gravity.
        [manager startDeviceMotionUpdatesToQueue:NSOperationQueue.mainQueue
                                    withHandler:^(CMDeviceMotion *motion, NSError *error) {
            if (error || !motion) {
                fprintf(stdout, "error %s\n", error.localizedDescription.UTF8String ?: "Headphone motion stream stopped.");
                failed = YES;
                return;
            }
            double x, y, z;
            if (acceleration) {
                CMAcceleration a = motion.userAcceleration;
                x = a.x; y = a.y; z = a.z;
            } else {
                CMRotationRate r = motion.rotationRate;
                x = r.x; y = r.y; z = r.z;
            }
            lastSample = NSProcessInfo.processInfo.systemUptime;
            printf("%.12g %.12g %.12g\n", x, y, z);
            fflush(stdout);
        }];
        while (!failed) {
            @autoreleasepool {
                // A closed Python pipeline should also stop an idle helper.
                struct pollfd pipe = {.fd = STDOUT_FILENO, .events = POLLIN};
                if (poll(&pipe, 1, 0) > 0) break;
                [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
                if (denied()) {
                    fputs("error Headphone motion permission was denied.\n", stdout);
                    failed = YES;
                } else if (CMHeadphoneMotionManager.authorizationStatus == CMAuthorizationStatusNotDetermined) {
                    // A person may still be answering the macOS consent dialog.
                    lastSample = NSProcessInfo.processInfo.systemUptime;
                } else if (NSProcessInfo.processInfo.systemUptime - lastSample > 5.0) {
                    fputs("error No motion samples. Connect and wear motion-capable AirPods or Beats headphones.\n", stdout);
                    failed = YES;
                }
            }
        }
        [manager stopDeviceMotionUpdates];
        return failed ? 1 : 0;
    }
}
