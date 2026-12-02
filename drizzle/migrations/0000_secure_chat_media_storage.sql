CREATE POLICY "conversation members read encrypted chat media"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'encrypted-chat-media'
  AND CASE
    WHEN (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN public.is_conversation_member((storage.foldername(name))[1]::uuid, auth.uid())
    ELSE false
  END
);

CREATE POLICY "conversation members upload own encrypted chat media"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'encrypted-chat-media'
  AND (storage.foldername(name))[2] = auth.uid()::text
  AND CASE
    WHEN (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN public.is_conversation_member((storage.foldername(name))[1]::uuid, auth.uid())
    ELSE false
  END
);

CREATE POLICY "conversation members delete own encrypted chat media"
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'encrypted-chat-media'
  AND (storage.foldername(name))[2] = auth.uid()::text
  AND CASE
    WHEN (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN public.is_conversation_member((storage.foldername(name))[1]::uuid, auth.uid())
    ELSE false
  END
);