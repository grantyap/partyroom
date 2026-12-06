import {
  activityCompletionResultValidator,
  activityWorkflowCompletionContextValidator,
  type ActivityWorkflowCompletionArgs,
} from "@partyroom/activities/internal";
import type { FunctionHandle } from "convex/server";
import { v } from "convex/values";
import { env, internalAction, internalMutation } from "../_generated/server";
import { parseWakeUrls } from "./wakeUrls";
import { sendWorkflowEvent, workflowStatus } from "./workflowManager";

export const notifyQueue = internalAction({
  args: { taskQueue: v.string() },
  returns: v.null(),
  handler: async (_ctx, { taskQueue }) => {
    const raw = process.env.ACTIVITY_WORKER_WAKE_URLS;
    const token = env.ACTIVITY_WORKER_TOKEN;
    if (!raw || !token) return null;
    const urls = parseWakeUrls(raw).get(taskQueue);
    if (!urls?.length) return null;
    await Promise.allSettled(
      urls.map((url) =>
        fetch(url, {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(1_500),
        }),
      ),
    );
    return null;
  },
});

export const onComplete = internalMutation({
  args: {
    activityId: v.string(),
    result: activityCompletionResultValidator,
    context: activityWorkflowCompletionContextValidator,
  },
  returns: v.null(),
  handler: async (ctx, args: ActivityWorkflowCompletionArgs) => {
    const completion = args.context.completion;
    if (completion) {
      await ctx.runMutation(completion.fnHandle as FunctionHandle<"mutation">, {
        activityId: args.activityId,
        result: args.result,
        context: completion.context,
      });
    }
    if ((await workflowStatus(ctx, args.context.workflowId)).type !== "inProgress") return null;
    await sendWorkflowEvent(
      ctx,
      args.result.kind === "success"
        ? {
            workflowId: args.context.workflowId,
            name: args.activityId,
            value: args.result.value,
          }
        : {
            workflowId: args.context.workflowId,
            name: args.activityId,
            error: args.result.kind === "failed" ? args.result.errorMessage : "Activity canceled",
          },
    );
    return null;
  },
});
