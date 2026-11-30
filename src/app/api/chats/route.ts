import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin, extractDeviceId, isValidUUID } from "@/lib/supabase";
import { cleanCompanyName } from "@/lib/utils";
import type { ChatMessage, RecentChat } from "@/types/chat";
import type { Market } from "@/types/stock";

// In-Memory Chat Fallback for dev / unconfigured Supabase
interface MemoryChatEntry {
  id: string;
  symbol: string;
  market: Market;
  companyName: string;
  createdAt: number;
  messages: ChatMessage[];
}

const gState = globalThis as unknown as {
  __stocklensMemoryChats?: Map<string, MemoryChatEntry[]>;
};

if (!gState.__stocklensMemoryChats) {
  gState.__stocklensMemoryChats = new Map();
}

const memoryChats = gState.__stocklensMemoryChats;

/**
 * GET /api/chats
 * Returns up to 20 recent chats for the anonymous device.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const deviceId = extractDeviceId(request, searchParams.get("deviceId"));
    if (!deviceId || !isValidUUID(deviceId)) {
      return NextResponse.json({ chats: [] });
    }

    const supabase = getSupabaseAdmin();

    if (supabase) {
      const { data, error } = await supabase
        .from("chats")
        .select("id, ticker, market, title, updated_at")
        .eq("device_id", deviceId)
        .order("updated_at", { ascending: false })
        .limit(20);

      if (error) {
        console.error("[GET /api/chats] Supabase fetch error:", error);
      } else if (data) {
        const chats: RecentChat[] = data.map((row) => ({
          id: row.id,
          symbol: row.ticker,
          market: (row.market === "NG" ? "NG" : "US") as Market,
          companyName: cleanCompanyName(row.title || row.ticker),
          createdAt: new Date(row.updated_at).getTime(),
        }));
        return NextResponse.json({ chats });
      }
    }

    const localList = memoryChats.get(deviceId) || [];
    const chats: RecentChat[] = localList.map((c) => ({
      id: c.id,
      symbol: c.symbol,
      market: c.market || "US",
      companyName: c.companyName,
      createdAt: c.createdAt,
    }));

    return NextResponse.json({ chats });
  } catch (err: unknown) {
    console.error("[GET /api/chats Error]:", err);
    return NextResponse.json({ chats: [] });
  }
}

/**
 * POST /api/chats
 * Creates or updates a conversation thread and persists its messages.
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

    const symbol = (body.symbol || "").trim().toUpperCase();
    const market: Market = body.market === "NG" ? "NG" : "US";
    const rawName = (body.companyName || "").trim();
    const companyName = cleanCompanyName(rawName || symbol);
    const messages = (body.messages || []) as ChatMessage[];

    if (!symbol) {
      return NextResponse.json(
        { error: "Ticker symbol is required." },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();
    let chatId = body.id && isValidUUID(body.id) ? body.id : "";

    if (supabase) {
      const nowIso = new Date().toISOString();

      // 1. Check if chat already exists for this device, ticker, and market
      const { data: existingChat, error: findErr } = await supabase
        .from("chats")
        .select("id")
        .eq("device_id", deviceId)
        .eq("ticker", symbol)
        .eq("market", market)
        .maybeSingle();

      if (findErr) {
        console.error("[POST /api/chats] Supabase lookup error:", findErr);
      }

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
        if (!chatId) chatId = crypto.randomUUID();
        await supabase.from("chats").insert({
          id: chatId,
          device_id: deviceId,
          ticker: symbol,
          market,
          title: companyName,
          updated_at: nowIso,
        });
      }

      // 2. Persist messages if provided
      if (messages.length > 0 && chatId) {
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

      // 3. Trim to max 20 most recent chats
      const { data: allChats } = await supabase
        .from("chats")
        .select("id")
        .eq("device_id", deviceId)
        .order("updated_at", { ascending: false });

      if (allChats && allChats.length > 20) {
        const excessIds = allChats.slice(20).map((c) => c.id);
        await supabase.from("chats").delete().in("id", excessIds);
      }
    } else {
      if (!chatId) chatId = crypto.randomUUID();
      const list = memoryChats.get(deviceId) || [];
      const updatedList = list.filter((c) => !(c.symbol === symbol && c.market === market) && c.id !== chatId);
      updatedList.unshift({
        id: chatId,
        symbol,
        market,
        companyName,
        createdAt: Date.now(),
        messages,
      });
      memoryChats.set(deviceId, updatedList.slice(0, 20));
    }

    return NextResponse.json({
      success: true,
      chat: {
        id: chatId,
        symbol,
        market,
        companyName,
        createdAt: Date.now(),
      },
    });
  } catch (err: unknown) {
    console.error("[POST /api/chats Error]:", err);
    return NextResponse.json(
      { error: "Unable to save chat." },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/chats?symbol=DANGCEM&market=NG or ?id=uuid
 * Deletes a chat session for this device.
 */
export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const deviceId = extractDeviceId(request, searchParams.get("deviceId"));
    if (!deviceId || !isValidUUID(deviceId)) {
      return NextResponse.json(
        { error: "Missing or invalid device ID." },
        { status: 400 }
      );
    }

    const id = searchParams.get("id");
    const symbol = searchParams.get("symbol")?.toUpperCase();
    const market = searchParams.get("market")?.toUpperCase() as Market | undefined;

    const supabase = getSupabaseAdmin();

    if (supabase) {
      let query = supabase.from("chats").delete().eq("device_id", deviceId);
      if (id && isValidUUID(id)) {
        query = query.eq("id", id);
      } else if (symbol) {
        query = query.eq("ticker", symbol);
        if (market) query = query.eq("market", market);
      }
      await query;
    } else {
      const list = memoryChats.get(deviceId) || [];
      memoryChats.set(
        deviceId,
        list.filter((c) => {
          if (id) return c.id !== id;
          if (symbol) {
            if (market) return !(c.symbol === symbol && c.market === market);
            return c.symbol !== symbol;
          }
          return true;
        })
      );
    }

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error("[DELETE /api/chats Error]:", err);
    return NextResponse.json(
      { error: "Unable to delete chat." },
      { status: 500 }
    );
  }
}
