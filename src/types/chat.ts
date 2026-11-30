import type { Market } from "@/types/stock";

export interface RecentChat {
  id: string;
  symbol: string;
  companyName: string;
  market?: Market;
  createdAt: number;
}

export type ChatActionType =
  | "overview"
  | "invested_earlier"
  | "compare"
  | "follow_up";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content?: string;
  symbol?: string;
  companyName?: string;
  market?: Market;
  actionType?: ChatActionType;
  compareSymbol?: string;
  compareMarket?: Market;
  timestamp: number;
}
