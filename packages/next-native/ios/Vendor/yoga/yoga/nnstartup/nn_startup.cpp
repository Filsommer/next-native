#ifdef __APPLE__
#include "nn_startup.h"
#include <atomic>
#include <fcntl.h>
#include <signal.h>
#include <unistd.h>

namespace {
// Main thread only except for record(). Never recycle a descriptor under a signal handler.
// An old marker cannot match the next random attempt, even if a state write is interrupted.
int fd = -1;
std::atomic<uint64_t> armed{0};
static_assert(decltype(armed)::is_always_lock_free);
constexpr int faults[] = {SIGABRT, SIGILL, SIGTRAP, SIGBUS, SIGSEGV, SIGFPE};

void record(int sig) {
    // No allocation, locks, logging or Swift. Restore the default fatal disposition and
    // deliver the signal again so the OS still reports the crash.
    signal(sig, SIG_DFL);
    const auto id = armed.load();
    if (id) (void)pwrite(fd, &id, sizeof(id), 0);
    raise(sig);
}
}

uint64_t NNStartupFailure(const char *path) {
    const int file = open(path, O_RDONLY | O_CLOEXEC);
    if (file < 0) return 0;
    uint64_t id;
    const auto n = read(file, &id, sizeof(id));
    close(file);
    return n == sizeof(id) ? id : 0;
}

bool NNStartupArm(const char *path, uint64_t attempt) {
    if (fd < 0) fd = open(path, O_WRONLY | O_CREAT | O_CLOEXEC, 0600);
    if (fd < 0) return false;
    armed.store(attempt);
    struct sigaction action{};
    action.sa_handler = record;
    sigemptyset(&action.sa_mask);
    for (int sig : faults) {
        struct sigaction old{};
        // Leave app crash reporters, language runtimes and ignored signals alone.
        if (!sigaction(sig, nullptr, &old) && old.sa_handler == SIG_DFL)
            sigaction(sig, &action, nullptr);
    }
    return true;
}

void NNStartupDisarm() {
    armed.store(0);
    for (int sig : faults) {
        struct sigaction old{};
        if (!sigaction(sig, nullptr, &old) && old.sa_handler == record)
            signal(sig, SIG_DFL);
    }
}
#endif
