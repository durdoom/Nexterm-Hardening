#pragma once
/* N2: global cap on detached one-shot task threads. */
#include <semaphore.h>
#include <errno.h>

#define NEXTERM_MAX_ASYNC_TASKS 64

static sem_t nexterm_task_sem;

static __attribute__((constructor)) void nexterm_task_sem_init(void) {
    sem_init(&nexterm_task_sem, 0, NEXTERM_MAX_ASYNC_TASKS);
}

/* Returns 0 and holds a slot, or -1 if the cap is reached (non-blocking). */
static int nexterm_task_acquire(void) {
    while (sem_trywait(&nexterm_task_sem) != 0) {
        if (errno == EAGAIN) return -1;
        if (errno != EINTR) return -1;
    }
    return 0;
}

static void nexterm_task_release(void) {
    sem_post(&nexterm_task_sem);
}
