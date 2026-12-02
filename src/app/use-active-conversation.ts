"use client";

import { useState } from "react";

export function useActiveConversation() {
  return useState<string | null | undefined>(undefined);
}
