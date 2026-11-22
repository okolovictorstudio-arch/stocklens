import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin, extractDeviceId, isValidUUID } from "@/lib/supabase";
import { cleanCompanyName } from "@/lib/utils";
import type { ChatMessage } from "@/types/chat";
import type { Market } from "@/types/stock";

export const maxDuration = 30;

interface MigrationChatPayload {
  symbol: string;
  market?: Market;
  companyName?: string;
  messages?: ChatMessage[];
  createdAt?: number;
}

/**
 * POST /api/chats/migrate
 * One-time batch migration of localStorage chats to Supabase for an anonymous device ID.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const deviceId = extractDeviceId(request, body.deviceId);

    if (!deviceId || !isValidUUID(deviceId)) {
      return NextResponse.json(
        { error: "Missing or invalid device ID." },
        { status: 400 }
      );
    }

    const rawChats = (body.chats || []) as MigrationChatPayload[];
    if (!Array.isArray(rawChats) || rawChats.length === 0) {
      return NextResponse.json({ success: true, migratedCount: 0, tickers: [] });
    }

    // Limit to max 20 chats
    const candidateChats = rawChats.slice(0, 20);
    const supabase = getSupabaseAdmin();

    if (!supabase) {
      return NextResponse.json({
        success: true,
        migratedCount: candidateChats.length,
        tickers: candidateChats.map((c) => (c.symbol || "").toUpperCase()),
      });
    }

    const successfullyMigratedTickers: string[] = [];

    for (const chatItem of candidateChats) {
      const symbol = (chatItem.symbol || "").trim().toUpperCase();
      if (!symbol) continue;

      const market: Market = chatItem.market === "NG" ? "NG" : "US";
      const companyName = cleanCompanyName(chatItem.companyName || symbol);
      const messages = (chatItem.messages || []) as ChatMessage[];
      const nowIso = new Date(chatItem.createdAt || Date.now()).toISOString();

      try {
        let chatId: string;
        const { data: existingChat } = await supabase
          .from("chats")
          .select("id")
          .eq("device_id", deviceId)
          .eq("ticker", symbol)
          .eq("market", market)
          .maybeSingle();

        if (existingChat?.id) {
          chatId = existingChat.id;
          await supabase
            .from("chats")
            .update({
              title: companyName,
              updated_at: nowIso,
            })
            .eq("id", chatId);
        } else {
          chatId = crypto.randomUUID();
          await supabase.from("chats").insert({
            id: chatId,
            device_id: deviceId,
            ticker: symbol,
            market,
            title: companyName,
            updated_at: nowIso,
          });
        }

        // Persist messages if provided
        if (messages.length > 0) {
          await supabase
            .from("chat_messages")
            .delete()
            .eq("chat_id", chatId);

          const rows = messages.slice(0, 50).map((m) => ({
            chat_id: chatId,
            role: m.role === "user" ? "user" : "assistant",
            kind: m.actionType || "follow_up",
            payload: {
              content: typeof m.content === "string" ? m.content : "",
              symbol: m.symbol || symbol,
              market: m.market || market,
              companyName: m.companyName || companyName,
              compareSymbol: m.compareSymbol,
              compareMarket: m.compareMarket,
              timestamp: typeof m.timestamp === "number" ? m.timestamp : Date.now(),
            },
          }));

          await supabase.from("chat_messages").insert(rows);
        }

        successfullyMigratedTickers.push(symbol);
      } catch (err) {
        console.error(`[POST /api/chats/migrate] Error migrating chat for ${symbol}:`, err);
      }
    }

    return NextResponse.json({
      success: true,
      migratedCount: successfullyMigratedTickers.length,
      tickers: successfullyMigratedTickers,
    });
  } catch (err: unknown) {
    console.error("[POST /api/chats/migrate Unhandled Error]:", err);
    return NextResponse.json(
      { error: "Migration failed." },
      { status: 500 }
    );
  }
}
