/** The linked task's title, only when it says something the thread title does not. */
export function linkedTaskTitle(threadTitle: string, taskTitle: string | null | undefined): string | null {
  return taskTitle && threadTitle !== taskTitle && threadTitle !== `업무 대화: ${taskTitle}` ? taskTitle : null
}
