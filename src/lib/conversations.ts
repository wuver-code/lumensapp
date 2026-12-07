import { supabase } from "@/integrations/supabase/client";

/** Reuse or create a private one-to-one conversation between accepted contacts. */
export async function openDirectConversation(currentUserId: string, otherUserId: string): Promise<string> {
  if (!currentUserId || !otherUserId || currentUserId === otherUserId) {
    throw new Error("Choose another seyo! contact to start a chat.");
  }

  const { data: accepted, error: contactError } = await supabase.rpc("are_contacts", {
    _a: currentUserId,
    _b: otherUserId,
  });
  if (contactError) throw new Error(contactError.message);
  if (!accepted) throw new Error("You can only chat with accepted contacts.");

  const { data: ownMemberships, error: ownMembershipError } = await supabase
    .from("conversation_members")
    .select("conversation_id")
    .eq("user_id", currentUserId);
  if (ownMembershipError) throw new Error(ownMembershipError.message);

  const ownConversationIds = (ownMemberships ?? []).map((membership) => membership.conversation_id);
  if (ownConversationIds.length > 0) {
    const { data: sharedMemberships, error: sharedMembershipError } = await supabase
      .from("conversation_members")
      .select("conversation_id, user_id")
      .in("conversation_id", ownConversationIds)
      .in("user_id", [currentUserId, otherUserId]);
    if (sharedMembershipError) throw new Error(sharedMembershipError.message);

    const membersByConversation = new Map<string, Set<string>>();
    for (const membership of sharedMemberships ?? []) {
      const members = membersByConversation.get(membership.conversation_id) ?? new Set<string>();
      members.add(membership.user_id);
      membersByConversation.set(membership.conversation_id, members);
    }
    const sharedIds = [...membersByConversation]
      .filter(([, members]) => members.has(currentUserId) && members.has(otherUserId))
      .map(([conversationId]) => conversationId);

    if (sharedIds.length > 0) {
      const { data: conversations, error: conversationError } = await supabase
        .from("conversations")
        .select("id, last_message_at")
        .eq("is_group", false)
        .in("id", sharedIds)
        .order("last_message_at", { ascending: false });
      if (conversationError) throw new Error(conversationError.message);

      const candidateIds = (conversations ?? []).map((conversation) => conversation.id);
      if (candidateIds.length > 0) {
        const { data: allMembers, error: allMembersError } = await supabase
          .from("conversation_members")
          .select("conversation_id, user_id")
          .in("conversation_id", candidateIds);
        if (allMembersError) throw new Error(allMembersError.message);

        const countByConversation = new Map<string, number>();
        for (const member of allMembers ?? []) {
          countByConversation.set(member.conversation_id, (countByConversation.get(member.conversation_id) ?? 0) + 1);
        }
        const directConversation = (conversations ?? []).find((conversation) => countByConversation.get(conversation.id) === 2);
        if (directConversation) return directConversation.id;
      }
    }
  }

  const { data: conversation, error: createError } = await supabase
    .from("conversations")
    .insert({ created_by: currentUserId, is_group: false })
    .select("id")
    .single();
  if (createError || !conversation) throw new Error(createError?.message ?? "Could not start this chat.");

  const { error: ownInsertError } = await supabase.from("conversation_members").insert({
    conversation_id: conversation.id,
    user_id: currentUserId,
  });
  if (ownInsertError) throw new Error(ownInsertError.message);

  const { error: otherInsertError } = await supabase.from("conversation_members").insert({
    conversation_id: conversation.id,
    user_id: otherUserId,
  });
  if (otherInsertError) {
    await supabase
      .from("conversation_members")
      .delete()
      .eq("conversation_id", conversation.id)
      .eq("user_id", currentUserId);
    throw new Error(otherInsertError.message);
  }

  return conversation.id;
}