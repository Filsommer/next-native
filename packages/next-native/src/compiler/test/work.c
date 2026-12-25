// work.c <pid>: prints the instructions process <pid> has retired (all its threads), for test/work.ts.
#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

int main(int argc, char **argv) {
  struct rusage_info_v4 ri;
  if (argc != 2 || proc_pid_rusage(atoi(argv[1]), RUSAGE_INFO_V4, (rusage_info_t *)&ri) != 0) {
    perror("proc_pid_rusage");
    return 1;
  }
  printf("%llu\n", ri.ri_instructions);
  return 0;
}
