/**
 * Lets code outside the task list (e.g. a tapped push notification) open a task's details.
 * The Tasks screen listens; if it isn't mounted yet, the request waits until it is.
 */
type Listener = (taskId: string) => void;
let listener: Listener | null = null;
let pending: string | null = null;

export function requestOpenTask(taskId: string) {
  if (listener) listener(taskId);
  else pending = taskId;
}

export function setOpenTaskListener(fn: Listener | null) {
  listener = fn;
  if (fn && pending) {
    const id = pending;
    pending = null;
    fn(id);
  }
}
