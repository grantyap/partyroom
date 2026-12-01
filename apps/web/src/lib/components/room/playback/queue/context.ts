import { getContext, setContext } from "svelte";

type QueueListErrorReporter = (message: string | null) => void;

const QUEUE_LIST_ERROR_CONTEXT = Symbol("playback-queue-list-error");

export function setQueueListErrorReporter(reporter: QueueListErrorReporter) {
  setContext(QUEUE_LIST_ERROR_CONTEXT, reporter);
}

export function getQueueListErrorReporter() {
  return getContext<QueueListErrorReporter | undefined>(QUEUE_LIST_ERROR_CONTEXT);
}
