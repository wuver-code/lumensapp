import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Send, ShieldCheck, ImagePlus, Mic, Square, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { decryptFrom, decryptMediaFrom, encryptFor, encryptMediaFor, ensureKeypair, type EncryptedMediaKey } from "@/lib/crypto";
import { saveMessage, listMessages, type LocalMessage } from "@/lib/messageStore";
import { compressImageBlob, blobToDataUrl, startVoiceRecorder, type Recorder } from "@/lib/media";
import { Avatar } from "@/components/Avatar";

export const Route = createFileRoute("/chat/$id")({
  component: ChatRoom,
  head: () => ({ meta: [
    { title: "Conversation — seyo!" },
    { name: "description", content: "Send private, end-to-end encrypted messages on seyo!." },
    { property: "og:title", content: "Conversation — seyo!" },
    { property: "og:description", content: "Send private, end-to-end encrypted messages on seyo!." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
});

const MEDIA_BUCKET = "encrypted-chat-media";
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;

type StoredMessageRow = {
  id: string;
  conversation_id: string;
  sender_id: string;
  kind: string;
  content: string | null;
  created_at: string;
};

type EncryptedMediaContent = {
  storagePath: string;
  fileIv: string;
  encryptedFileKey: EncryptedMediaKey;
  mimeType: string;
};

function ChatRoom() {
  const { id } = useParams({ from: "/chat/$id" });
  const { user } = useAuth();
  const [msgs, setMsgs] = useState<LocalMessage[]>([]);
  const [text, setText] = useState("");
  const [peerKey, setPeerKey] = useState<string | null>(null);
  const [peerName, setPeerName] = useState("Conversation");
  const [peerAvatar, setPeerAvatar] = useState<string | null>(null);
  const [peerId, setPeerId] = useState<string | null>(null);
  const [isAcceptedContact, setIsAcceptedContact] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const [deliveredIds, setDeliveredIds] = useState<Set<string>>(() => new Set());
  const [recording, setRecording] = useState(false);
  const [sending, setSending] = useState(false);
  const recorderRef = useRef<Recorder | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const processedIdsRef = useRef(new Set<string>());
  const processingIdsRef = useRef(new Set<string>());
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerTypingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSentRef = useRef(0);

  // Load the device cache, then subscribe before syncing the server history to avoid gaps.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;

    (async () => {
      await ensureKeypair();
      const localMessages = await listMessages(id);
      if (cancelled) return;
      processedIdsRef.current = new Set(localMessages.map((message) => message.id));
      processingIdsRef.current.clear();
      setMsgs(localMessages);
      setPeerTyping(false);
      setDeliveredIds(new Set());

      const { data: members } = await supabase
        .from("conversation_members")
        .select("user_id")
        .eq("conversation_id", id);
      const peerIdLocal = (members ?? []).map((m) => m.user_id).find((u) => u !== user.id);
      if (!peerIdLocal) return;
      setPeerId(peerIdLocal);
      const { data: peer } = await supabase
        .from("profiles")
        .select("display_name, public_key, avatar_url")
        .eq("id", peerIdLocal)
        .maybeSingle();
      if (cancelled) return;
      setPeerName(peer?.display_name ?? "Conversation");
      setPeerAvatar(peer?.avatar_url ?? null);
      setPeerKey(peer?.public_key ?? null);
      const { data: accepted } = await supabase.rpc("are_contacts", { _a: user.id, _b: peerIdLocal });
      if (cancelled) return;
      setIsAcceptedContact(Boolean(accepted));
      const peerPublicKey = peer?.public_key;
      if (!peerPublicKey) return;

      const mergeMessage = (message: LocalMessage) => {
        if (cancelled) return;
        setMsgs((current) => {
          if (current.some((item) => item.id === message.id)) return current;
          return [...current, message].sort((a, b) => a.createdAt - b.createdAt);
        });
      };

      const ingestStoredRow = async (row: StoredMessageRow, includeOwnMessages: boolean) => {
        if (
          cancelled ||
          row.conversation_id !== id ||
          (!includeOwnMessages && row.sender_id === user.id) ||
          processedIdsRef.current.has(row.id) ||
          processingIdsRef.current.has(row.id) ||
          !row.content
        ) return;

        processingIdsRef.current.add(row.id);
        try {
          const stored = JSON.parse(row.content) as Record<string, unknown>;
          const timestamp = Date.parse(row.created_at);
          const createdAt = Number.isFinite(timestamp) ? timestamp : Date.now();
          let message: LocalMessage;

          if (row.kind === "text") {
            if (typeof stored.iv !== "string" || typeof stored.ct !== "string") return;
            const text = await decryptFrom(peerPublicKey, { iv: stored.iv, ct: stored.ct });
            message = { id: row.id, conversationId: id, senderId: row.sender_id, text, createdAt, kind: "text" };
          } else if (row.kind === "image" || row.kind === "audio") {
            const encryptedKey = stored.encryptedFileKey;
            if (
              typeof stored.storagePath !== "string" ||
              typeof stored.fileIv !== "string" ||
              typeof stored.mimeType !== "string" ||
              !encryptedKey || typeof encryptedKey !== "object" ||
              !("iv" in encryptedKey) || !("ct" in encryptedKey) ||
              typeof encryptedKey.iv !== "string" || typeof encryptedKey.ct !== "string"
            ) return;

            const { data: ciphertext, error } = await supabase.storage.from(MEDIA_BUCKET).download(stored.storagePath);
            if (error || !ciphertext) throw error ?? new Error("Attachment could not be downloaded");
            const plaintext = await decryptMediaFrom(
              peerPublicKey,
              ciphertext,
              stored.fileIv,
              { iv: encryptedKey.iv, ct: encryptedKey.ct },
              stored.mimeType,
            );
            const media = await blobToDataUrl(plaintext);
            message = {
              id: row.id,
              conversationId: id,
              senderId: row.sender_id,
              text: "",
              media,
              createdAt,
              kind: row.kind,
            };
          } else {
            return;
          }

          await saveMessage(message);
          processedIdsRef.current.add(row.id);
          mergeMessage(message);
          if (row.sender_id !== user.id && channelRef.current) {
            void channelRef.current.send({
              type: "broadcast",
              event: "delivered",
              payload: { from: user.id, messageId: row.id },
            });
          }
        } catch {
          // Keep the row eligible for a later sync if storage or decryption is temporarily unavailable.
        } finally {
          processingIdsRef.current.delete(row.id);
        }
      };

      let syncInProgress = false;
      const syncStoredMessages = async () => {
        if (syncInProgress || cancelled) return;
        syncInProgress = true;
        try {
          const cached = await listMessages(id);
          if (cancelled) return;
          for (const message of cached) processedIdsRef.current.add(message.id);
          setMsgs((current) => {
            const messagesById = new Map(current.map((message) => [message.id, message]));
            for (const message of cached) messagesById.set(message.id, message);
            return [...messagesById.values()].sort((a, b) => a.createdAt - b.createdAt);
          });
          const newestCachedTime = cached.reduce((latest, message) => Math.max(latest, message.createdAt), 0);
          let offset = 0;

          while (!cancelled) {
            let query = supabase
              .from("messages")
              .select("id, conversation_id, sender_id, kind, content, created_at")
              .eq("conversation_id", id)
              .order("created_at", { ascending: true })
              .range(offset, offset + 99);
            if (newestCachedTime > 0) query = query.gte("created_at", new Date(newestCachedTime).toISOString());

            const { data, error } = await query;
            if (error) {
              toast.error("Could not sync conversation messages");
              return;
            }
            const rows = (data ?? []) as StoredMessageRow[];
            for (const row of rows) await ingestStoredRow(row, true);
            if (rows.length < 100) break;
            offset += rows.length;
          }
        } finally {
          syncInProgress = false;
        }
      };

      const ch = supabase
        .channel(`e2ee-${id}`, { config: { broadcast: { self: false } } })
        .on("broadcast", { event: "typing" }, (event) => {
          const payload = event.payload as { from?: string; active?: boolean };
          if (payload.from !== peerIdLocal) return;
          setPeerTyping(Boolean(payload.active));
          if (peerTypingTimeoutRef.current) clearTimeout(peerTypingTimeoutRef.current);
          if (payload.active) {
            peerTypingTimeoutRef.current = setTimeout(() => setPeerTyping(false), 2500);
          }
        })
        .on("broadcast", { event: "delivered" }, (event) => {
          const payload = event.payload as { from?: string; messageId?: string };
          if (payload.from !== peerIdLocal || !payload.messageId) return;
          setDeliveredIds((current) => new Set(current).add(payload.messageId as string));
        })
        .on("postgres_changes", {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: `conversation_id=eq.${id}`,
        }, (event) => {
          void ingestStoredRow(event.new as StoredMessageRow, false);
        })
        .subscribe((status) => {
          if (status === "SUBSCRIBED" && !cancelled) void syncStoredMessages();
        });
      channelRef.current = ch;
    })().catch(() => {
      if (!cancelled) toast.error("Could not open this conversation");
    });

    return () => {
      cancelled = true;
      if (channelRef.current) supabase.removeChannel(channelRef.current);
      channelRef.current = null;
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      if (peerTypingTimeoutRef.current) clearTimeout(peerTypingTimeoutRef.current);
    };
  }, [id, user]);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs]);

  const sendPayload = async (payload: string | Blob, kind: "text" | "image" | "audio") => {
    if (!user || !peerKey || !channelRef.current || !isAcceptedContact) return false;
    setSending(true);
    const messageId = crypto.randomUUID();
    let uploadedPath: string | null = null;
    let messageInserted = false;
    try {
      let content: string;
      let localMedia: string | undefined;

      if (kind === "text") {
        if (typeof payload !== "string") throw new Error("Message text is invalid");
        const encrypted = await encryptFor(peerKey, payload);
        content = JSON.stringify(encrypted);
      } else {
        if (!(payload instanceof Blob)) throw new Error("Attachment is invalid");
        if (payload.size + 16 > MAX_MEDIA_BYTES) throw new Error("Attachment must be smaller than 20 MB");
        localMedia = await blobToDataUrl(payload);
        const encrypted = await encryptMediaFor(peerKey, payload);
        if (encrypted.ciphertext.size > MAX_MEDIA_BYTES) throw new Error("Attachment must be smaller than 20 MB");
        uploadedPath = `${id}/${user.id}/${messageId}.enc`;
        const { error: uploadError } = await supabase.storage.from(MEDIA_BUCKET).upload(uploadedPath, encrypted.ciphertext, {
          contentType: "application/octet-stream",
          upsert: false,
        });
        if (uploadError) throw uploadError;
        const mediaContent: EncryptedMediaContent = {
          storagePath: uploadedPath,
          fileIv: encrypted.fileIv,
          encryptedFileKey: encrypted.keyEnvelope,
          mimeType: payload.type || (kind === "image" ? "image/jpeg" : "audio/webm"),
        };
        content = JSON.stringify(mediaContent);
      }

      const { data: inserted, error: insertError } = await supabase
        .from("messages")
        .insert({
          id: messageId,
          conversation_id: id,
          sender_id: user.id,
          kind,
          content,
        })
        .select("id, created_at")
        .single();
      if (insertError || !inserted) throw insertError ?? new Error("Message could not be saved");
      messageInserted = true;

      const msg: LocalMessage = {
        id: messageId,
        conversationId: id,
        senderId: user.id,
        text: typeof payload === "string" ? payload : "",
        media: kind === "text" ? undefined : localMedia,
        kind,
        createdAt: Date.parse(inserted.created_at),
      };
      if (!Number.isFinite(msg.createdAt)) msg.createdAt = Date.now();
      try {
        await saveMessage(msg);
        processedIdsRef.current.add(msg.id);
      } catch {
        toast.error("Message sent, but its local copy could not be saved");
      }
      setMsgs((current) => current.some((item) => item.id === msg.id)
        ? current
        : [...current, msg].sort((a, b) => a.createdAt - b.createdAt));
      await supabase.from("conversations").update({ last_message_at: new Date().toISOString() }).eq("id", id);
      return true;
    } catch (error) {
      if (uploadedPath && !messageInserted) {
        await supabase.storage.from(MEDIA_BUCKET).remove([uploadedPath]);
      }
      toast.error(error instanceof Error ? error.message : "Message could not be sent");
      return false;
    } finally {
      setSending(false);
    }
  };

  const sendText = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = text.trim();
    if (!content) return;
    if (await sendPayload(content, "text")) {
      setText("");
      notifyTyping("");
    }
  };

  const notifyTyping = (value: string) => {
    if (!user || !channelRef.current || !isAcceptedContact) return;
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    if (!value.trim()) {
      void channelRef.current.send({ type: "broadcast", event: "typing", payload: { from: user.id, active: false } });
      return;
    }
    const now = Date.now();
    if (now - lastTypingSentRef.current >= 1000) {
      lastTypingSentRef.current = now;
      void channelRef.current.send({ type: "broadcast", event: "typing", payload: { from: user.id, active: true } });
    }
    typingTimeoutRef.current = setTimeout(() => {
      void channelRef.current?.send({ type: "broadcast", event: "typing", payload: { from: user.id, active: false } });
    }, 1800);
  };

  const onPickImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const compressed = await compressImageBlob(file);
      await sendPayload(compressed, "image");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Could not attach image");
    }
  };

  const toggleRecording = async () => {
    if (!isAcceptedContact) return;
    if (recording && recorderRef.current) {
      try {
        const blob = await recorderRef.current.stop();
        recorderRef.current = null;
        setRecording(false);
        await sendPayload(blob, "audio");
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : "Recording failed");
      }
      return;
    }
    try {
      recorderRef.current = await startVoiceRecorder();
      setRecording(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Microphone unavailable");
    }
  };

  const cancelRecording = () => {
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setRecording(false);
  };

  const canSend = Boolean(peerKey && isAcceptedContact);

  return (
    <div className="min-h-screen flex flex-col mx-auto max-w-md">
      <header className="sticky top-0 z-10 backdrop-blur-xl bg-background/60 border-b border-white/10 flex items-center gap-3 px-4 py-3">
        <Link to="/chat" className="text-muted-foreground" aria-label="Back"><ArrowLeft className="h-5 w-5" /></Link>
        {peerId ? (
          <Link to="/profile/$userId" params={{ userId: peerId }} className="shrink-0">
            <Avatar url={peerAvatar} name={peerName} size={36} />
          </Link>
        ) : (
          <Avatar name={peerName} size={36} />
        )}
        <div className="flex-1 min-w-0">
          <h1 className="font-bold truncate text-sm">{peerName}</h1>
          <p className="text-[11px] inline-flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 font-semibold">
              <ShieldCheck className="h-3 w-3" /> Encrypted
            </span>
            {!isAcceptedContact && peerId && (
              <span className="text-amber-600 dark:text-amber-400">· not a contact</span>
            )}
          </p>
        </div>
      </header>
      <main className="flex-1 px-4 py-4 space-y-2 overflow-y-auto">
        {peerId && !peerKey && (
          <p className="text-center text-xs text-muted-foreground py-8">
            Waiting for the other person to open seyo! to exchange keys…
          </p>
        )}
        {!isAcceptedContact && peerId && (
          <div className="glass-strong rounded-2xl p-4 text-center text-sm shadow-soft">
            <p className="font-semibold mb-1">Sending is locked</p>
            <p className="text-xs text-muted-foreground mb-3">
              You can only send messages once {peerName} accepts your contact request.
            </p>
            <Link to="/find" className="inline-flex items-center gap-2 rounded-full bg-foreground text-background px-3 py-1.5 text-xs font-semibold">
              Manage requests
            </Link>
          </div>
        )}
        {msgs.map((m) => {
          const mine = m.senderId === user?.id;
          const bubble = `max-w-[78%] rounded-2xl text-sm shadow-soft ${mine ? "bg-foreground text-background" : "glass-strong"}`;
          return (
            <div key={m.id} className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
              {m.kind === "image" && m.media ? (
                <div className={`${bubble} overflow-hidden p-1`}>
                  <img src={m.media} alt="attachment" className="rounded-xl max-h-72 w-auto" />
                </div>
              ) : m.kind === "audio" && m.media ? (
                <div className={`${bubble} px-3 py-2`}>
                  <audio src={m.media} controls className="h-9" />
                </div>
              ) : (
                <div className={`${bubble} px-4 py-2`}>{m.text}</div>
              )}
              {mine && deliveredIds.has(m.id) && <span className="px-2 pt-1 text-[10px] text-muted-foreground">Delivered</span>}
            </div>
          );
        })}
        {peerTyping && <p className="text-center text-xs text-muted-foreground" aria-live="polite">{peerName} is typing…</p>}
        <div ref={endRef} />
      </main>
      <form onSubmit={sendText} className="sticky bottom-0 px-3 py-3 glass-strong flex items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={onPickImage}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={!canSend || sending}
          className="h-10 w-10 rounded-full glass flex items-center justify-center disabled:opacity-50"
          aria-label="Attach image"
        >
          <ImagePlus className="h-4 w-4" />
        </button>
        {recording ? (
          <div className="flex-1 flex items-center gap-2 rounded-full bg-rose-500/10 text-rose-600 dark:text-rose-300 px-4 py-2.5 text-sm">
            <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
            Recording… tap stop to send
            <button type="button" onClick={cancelRecording} className="ml-auto"><X className="h-4 w-4" /></button>
          </div>
        ) : (
          <input
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              notifyTyping(e.target.value);
            }}
            placeholder={!isAcceptedContact ? "Locked — accept contact first" : peerKey ? "Encrypted message…" : "Waiting for keys…"}
            disabled={!canSend || sending}
            className="flex-1 bg-foreground/5 rounded-full px-4 py-2.5 text-sm outline-none disabled:opacity-60"
          />
        )}
        <button
          type="button"
          onClick={toggleRecording}
          disabled={!canSend}
          className={`h-10 w-10 rounded-full flex items-center justify-center disabled:opacity-50 ${recording ? "bg-rose-500 text-white" : "glass"}`}
          aria-label={recording ? "Stop recording" : "Record voice note"}
        >
          {recording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </button>
        <button
          type="submit"
          disabled={!canSend || !text.trim() || sending}
          className="h-10 w-10 rounded-full bg-foreground text-background flex items-center justify-center disabled:opacity-50"
          aria-label="Send"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
