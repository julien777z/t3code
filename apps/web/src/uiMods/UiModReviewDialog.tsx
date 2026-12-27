import { FileDiff } from "@pierre/diffs/react";
import { parseDiffFromFile } from "@pierre/diffs";
import { uiModReviewImages, uiModSources } from "@t3tools/client-runtime/ui-mods";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UiMod, UiModId, UiModReview, UiModRevision } from "@t3tools/contracts/uiMod";
import { textDirection } from "@t3tools/shared/textDirection";
import { getMessages, T, useGT, Var } from "gt-react";
import { useEffect, useState } from "react";

import { useAssetUrlState } from "../assets/assetUrls";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { useTheme } from "../hooks/useTheme";
import { resolveDiffThemeName } from "../lib/diffRendering";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { UiModPageFrame } from "./UiModPageFrame";
import { useUiModCommands } from "./useUiModCommands";

/** Shows an agent's edit to a mod, and takes the user's answer to exactly that edit. */
function UiModReviewDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly mod: UiMod;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const { mod, environmentId } = props;
  const name = (mod.pending?.version ?? mod.approved)?.name ?? mod.id;
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-3xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>
            <span dir={textDirection(name)}>{gt`Review ${{ name }}`}</span>
          </DialogTitle>
          <DialogDescription>
            <ReviewSummary mod={mod} />
          </DialogDescription>
        </DialogHeader>
        {mod.pending ? (
          <ReviewBody
            // An edit that replaces this one starts the review over.
            key={mod.pending.revision}
            environmentId={environmentId}
            mod={mod}
            pending={mod.pending}
            onClose={() => props.onOpenChange(false)}
          />
        ) : (
          <DialogPanel>
            <p className="text-muted-foreground text-sm">
              <T>This edit was already decided.</T>
            </p>
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function ReviewSummary({ mod }: { readonly mod: UiMod }) {
  switch (mod.pending?.kind) {
    case "delete":
      return <T>An agent wants to delete this mod. It stays on until you approve.</T>;
    case "off":
      return <T>An agent wants to turn this mod off. It stays on until you approve.</T>;
    case "on":
      return <T>An agent wants to turn this mod on.</T>;
    default:
      return mod.approved === null ? (
        <T>An agent wants to add this to T3 Code. Nothing shows until you approve.</T>
      ) : mod.enabled ? (
        <T>An agent wants to change this mod. The version you approved stays until you decide.</T>
      ) : (
        <T>An agent wants to change this mod. Approving also turns it back on.</T>
      );
  }
}

function ReviewBody(props: {
  readonly environmentId: EnvironmentId;
  readonly mod: UiMod;
  readonly pending: NonNullable<UiMod["pending"]>;
  readonly onClose: () => void;
}) {
  const { environmentId, mod, pending } = props;
  const { id } = mod;
  const canDecide = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const { busy, decide } = useUiModCommands(environmentId);
  const { resolvedTheme } = useTheme();
  const load = useAtomCommand(serverEnvironment.reviewUiMod, { reportFailure: false });
  const [review, setReview] = useState<UiModReview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads both versions once for the edit this body is keyed by
  useEffect(() => {
    let current = true;
    void load({ environmentId, input: { id } }).then(async (result) => {
      if (!current) return;
      if (result._tag !== "Failure") setReview(result.value);
      else if (!isAtomCommandInterrupted(result)) {
        setProblem(atomCommandFailureMessage(result, await getMessages()));
      }
    });
    return () => {
      current = false;
    };
  }, [load, environmentId, id]);
  // The answer names what is on screen, so it can only be to that.
  const loaded = review?.pending?.revision === pending.revision;
  const sources = review && loaded ? uiModSources(review) : [];
  const answer = async (decision: "approve" | "decline") => {
    if (await decide({ id, revision: pending.revision, decision })) props.onClose();
  };
  const { version } = pending;
  return (
    <>
      <DialogPanel>
        {version?.hasCode ? (
          <p className="text-sm text-warning-foreground">
            <T>
              It runs code on the machine T3 Code runs on, with your access to files and the
              network. It can read your threads and send them messages. Read the code before you
              approve.
            </T>
          </p>
        ) : null}
        {(["panel", "strip"] as const).map((page) =>
          version?.[page] ? (
            <section key={page} className="space-y-2">
              <h3 className="font-medium text-sm">
                {page === "panel" ? <T>Panel preview</T> : <T>Strip preview</T>}
              </h3>
              <div
                className="overflow-hidden rounded-lg border"
                style={{ height: version.strip && page === "strip" ? version.strip.height : 280 }}
              >
                <UiModPageFrame
                  key={version[page].page}
                  environmentId={environmentId}
                  threadRef={null}
                  modId={id}
                  revision={version.revision}
                  page={page}
                  title={version.name}
                  hasCode={false}
                />
              </div>
            </section>
          ) : null,
        )}
        {uiModReviewImages(mod).map(({ when, revision }) => (
          <section key={revision} className="space-y-2">
            <h3 className="font-medium text-sm">
              {when === "now" ? (
                <T>Background now</T>
              ) : when === "after" ? (
                <T>Background after</T>
              ) : (
                <T>Background</T>
              )}
            </h3>
            <ReviewImage environmentId={environmentId} modId={id} revision={revision} />
          </section>
        ))}
        {problem ? (
          <p role="alert" className="text-destructive-foreground text-sm">
            {problem}
          </p>
        ) : null}
        {sources.map(({ name, before, after }) => (
          <section key={name} className="space-y-2">
            <h3 className="font-medium text-sm">{name}</h3>
            <div className="max-h-96 overflow-auto rounded-lg border">
              <FileDiff
                fileDiff={parseDiffFromFile({ name, contents: before }, { name, contents: after })}
                options={{
                  diffStyle: "unified",
                  disableFileHeader: true,
                  overflow: "wrap",
                  theme: resolveDiffThemeName(resolvedTheme),
                }}
              />
            </div>
          </section>
        ))}
      </DialogPanel>
      <DialogFooter>
        <Button
          variant="outline"
          disabled={!canDecide || busy}
          onClick={() => void answer("decline")}
        >
          <T>Decline</T>
        </Button>
        <Button disabled={!canDecide || busy || !loaded} onClick={() => void answer("approve")}>
          <T>Approve</T>
        </Button>
      </DialogFooter>
    </>
  );
}

function ReviewImage(props: {
  readonly environmentId: EnvironmentId;
  readonly modId: UiModId;
  readonly revision: UiModRevision;
}) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const asset = useAssetUrlState(props.environmentId, {
    _tag: "ui-mod-background",
    modId: props.modId,
    revision: props.revision,
  });
  if (failed || asset._tag === "Failure") {
    return (
      <p role="alert" className="text-destructive-foreground text-sm">
        <T>The image could not be shown.</T>
      </p>
    );
  }
  if (asset._tag !== "Success") return <div className="h-48 rounded-lg border" />;
  return (
    <img
      src={asset.url}
      alt={gt`Background image`}
      className="max-h-72 w-full rounded-lg border object-contain"
      onError={() => setFailed(true)}
    />
  );
}

/** Opens the review of a waiting edit. */
export function UiModReviewButton(props: {
  readonly environmentId: EnvironmentId;
  readonly mod: UiMod;
}) {
  const [open, setOpen] = useState(false);
  const name = (props.mod.pending?.version ?? props.mod.approved)?.name ?? props.mod.id;
  const gt = useGT();
  return (
    <>
      <Button size="xs" aria-label={gt`Review ${{ name }}`} onClick={() => setOpen(true)}>
        <T>Review</T>
      </Button>
      <UiModReviewDialog {...props} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** In the thread whose agent asked: an edit is waiting. */
export function UiModPendingNotice(props: {
  readonly environmentId: EnvironmentId;
  readonly mod: UiMod;
}) {
  const name = (props.mod.pending?.version ?? props.mod.approved)?.name ?? props.mod.id;
  return (
    <div
      role="status"
      className="flex min-h-10 items-center gap-3 rounded-xl border bg-card px-3 py-1.5 text-sm"
    >
      <span className="min-w-0 flex-1 truncate">
        <T>
          <Var>{name}</Var> is waiting for your approval
        </T>
      </span>
      <UiModReviewButton {...props} />
    </div>
  );
}
