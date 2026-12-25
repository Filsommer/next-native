"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Heart, Search, Send, SquarePen, X } from "lucide-react";
import { Avatar, people } from "../../people";
import { pictures } from "../../data";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSocial, change, type Thread, type Message } from "../../state";
import "./inbox.css";

const conversations = [
  {
    note: "Golden hour",
    age: "2m",
    lines: [
      "Are you bringing your camera?",
      "Of course! Same spot as last time?",
      "Meet you by the pier at 6 ✨",
    ],
  },
  {
    note: "Out of office",
    age: "12m",
    lines: ["Just landed!", "How was the flight?", "Slept the whole way 😴"],
  },
  {
    note: "On film 🎞️",
    age: "31m",
    lines: ["Got the scans back today", "Did the lake one turn out?", "That light was unreal"],
  },
  {
    note: "Coffee?",
    age: "1h",
    lines: ["Still on for tomorrow?", "Yes, I’m free after ten", "I know a good coffee spot"],
  },
  {
    note: "5k done 🏃",
    age: "3h",
    lines: ["We took the long way home", "How far did you run?", "Five kilometers and a bakery stop"],
  },
  {
    note: "In the studio",
    age: "5h",
    lines: ["I’m printing a few photos", "Save me one of the city!", "Already framed it for you 🖤"],
  },
  {
    note: "Weekend mode",
    age: "1d",
    lines: ["The waves look good this week", "Sunday morning?", "I’ll bring the boards"],
  },
  {
    note: "New prints",
    age: "2d",
    lines: ["The Kyoto series is ready", "Can I see it on Friday?", "Come by the studio at noon"],
  },
  {
    note: "Fresh roast",
    age: "3d",
    lines: ["We’re trying a new blend", "Tell me it’s the Colombian one", "You guessed it ☕"],
  },
  {
    note: "Walk time",
    age: "4d",
    lines: ["Guess who found the tennis ball", "Cooper!", "He’s still carrying it around"],
  },
  {
    note: "Trail day",
    age: "5d",
    lines: ["The ridge trail is open", "Is there still snow?", "Just a little near the summit"],
  },
];

// All in-app chat links start in the inbox. On a direct load (or a reload),
// the previous browser entry can be any site. Keep this hint in memory.
let openedFromInbox: number | undefined;
const contacts = people.map((_, i) => i).slice(1);
const story = (i: number) => conversations[(i - 1) % conversations.length];

function clock(time: number) {
  const date = new Date(time);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function Chat({
  user,
  thread,
  photos,
  update,
  back,
}: {
  user: number;
  thread: Thread;
  photos: string[];
  update: (next: Thread) => void;
  back: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const person = people[user];
  const sent = thread.sent ?? [];
  const draft = thread.draft ?? "";
  // The feed appends shares independently. Each text remembers where it sits among them.
  const history: (string | Message)[] = [];
  let photoIndex = 0;
  for (const message of sent) {
    history.push(...photos.slice(photoIndex, message.photoCount), message);
    photoIndex = message.photoCount;
  }
  history.push(...photos.slice(photoIndex));
  useEffect(() => {
    const pane = list.current;
    if (!pane) return;
    // Let native layout commit the new bubble before reading the scroll range.
    const frame = requestAnimationFrame(() => {
      pane.scrollTop = pane.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [sent.length, photos.length]);
  useEffect(() => {
    const pane = list.current;
    if (!pane) return;
    let height = pane.clientHeight;
    const resize = new ResizeObserver(() => {
      // The keyboard and a growing composer can both shrink the available space.
      const next = pane.clientHeight;
      if (next !== height && pane.scrollHeight - pane.scrollTop - height < 60) {
        pane.scrollTop = pane.scrollHeight;
      }
      height = next;
    });
    resize.observe(pane);
    return () => resize.disconnect();
  }, []);

  function send(text: string) {
    if (!text.trim()) return;
    update({
      read: true,
      draft: "",
      sent: [...sent, { text: text.trim(), time: Date.now(), photoCount: photos.length }],
    });
  }

  return (
    <section className="dm-chat" aria-label={`Conversation with ${person.name}`}>
      <header className="row dm-chat-header">
        <button className="icon" aria-label="Back to messages" onClick={back}>
          <ArrowLeft />
        </button>
        <Avatar user={user} size={38} />
        <div>
          <strong>{person.name}</strong>
          <p className="dm-meta">@{person.id}</p>
        </div>
      </header>
      <div className="dm-scroll" role="log" ref={list}>
        <div className="dm-intro">
          <Avatar user={user} size={86} />
          <h2>{person.name}</h2>
          <span className="dm-meta">@{person.id}</span>
          <p className="dm-meta">Messages stay on this device</p>
        </div>
        {story(user).lines.map((line, i) =>
          i % 2 ? (
            <p className="dm-bubble dm-mine" key={i}>
              {line}
            </p>
          ) : (
            <div className="dm-incoming" key={i}>
              <Avatar user={user} size={26} />
              <p className="dm-bubble">{line}</p>
            </div>
          ),
        )}
        {history.map((message, i) =>
          typeof message === "string" ? (
            <img key={i} className="dm-photo" src={pictures[message]} alt="Shared photo" />
          ) : (
            <p
              key={i}
              className="dm-bubble dm-mine"
              aria-label={`You at ${clock(message.time)}: ${message.text}`}
            >
              {message.text}
            </p>
          ),
        )}
      </div>
      <div className="row dm-compose">
        <textarea
          aria-label="Message"
          placeholder="Message..."
          rows={1}
          value={draft}
          onChange={(event) => update({ ...thread, draft: event.target.value })}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              window.matchMedia("(pointer: fine)").matches
            ) {
              event.preventDefault();
              send(draft);
            }
          }}
        />
        {draft.trim() ? (
          <button
            onMouseDown={(event) => event.preventDefault()}
            className="icon dm-send"
            onClick={() => send(draft)}
            aria-label="Send message"
          >
            <Send size={20} />
          </button>
        ) : (
          <button className="icon" onClick={() => send("❤️")} aria-label="Send a heart">
            <Heart size={25} />
          </button>
        )}
      </div>
    </section>
  );
}

export default function Messages({ user = 0 }: { user?: number }) {
  const { shared, chats } = useSocial();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [unread, setUnread] = useState(false);
  const [choosing, setChoosing] = useState(false);

  const thread = (i: number): Thread => chats?.[people[i].id] ?? {};
  function update(i: number, next: Thread) {
    change({ chats: { ...chats, [people[i].id]: next } });
  }
  function open(i: number) {
    openedFromInbox = i;
    update(i, { ...thread(i), read: true });
    if (choosing) {
      setChoosing(false);
      setQuery("");
    }
  }
  if (user) {
    return (
      <Chat
        user={user}
        photos={shared[user] ?? []}
        thread={thread(user)}
        update={(next) => update(user, next)}
        back={() => (openedFromInbox === user ? router.back() : router.replace("/messages"))}
      />
    );
  }

  const match = query.trim().replace(/^@/, "").toLowerCase();
  const isNew = (i: number) => i <= 2 && !thread(i).read && !shared[i]?.length;
  const last = (i: number) => {
    const sent = thread(i).sent;
    return sent?.[sent.length - 1];
  };
  const photoLast = (i: number) => (shared[i]?.length ?? 0) > (last(i)?.photoCount ?? 0);
  const rank = (i: number) => (photoLast(i) ? Number.MAX_SAFE_INTEGER : (last(i)?.time ?? 0));
  const results = contacts.filter(
    (i) => (!unread || isNew(i)) && `${people[i].name} ${people[i].id}`.toLowerCase().includes(match),
  );
  results.sort((a, b) => (choosing ? people[a].name.localeCompare(people[b].name) : rank(b) - rank(a)));

  return (
    <section className="dm-inbox">
      <header className="row dm-heading">
        <h1>{choosing ? "New message" : people[0].id}</h1>
        <button
          className="icon"
          aria-label={choosing ? "Close" : "New message"}
          onClick={() => {
            setChoosing(!choosing);
            setQuery("");
            setUnread(false);
          }}
        >
          {choosing ? <X /> : <SquarePen />}
        </button>
      </header>
      <div className="row dm-search">
        <Search size={19} />
        <input
          aria-label="Search messages"
          placeholder="Search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button className="icon" aria-label="Clear search" onClick={() => setQuery("")}>
            <X size={19} />
          </button>
        )}
      </div>
      {!choosing && !match && !unread && (
        <div className="dm-notes">
          {contacts.map((i) => (
            <Link key={i} className="dm-note" href={"/messages/" + i} onNavigate={() => open(i)}>
              <span className="dm-thought">{story(i).note}</span>
              <Avatar user={i} size={72} />
              <span className="dm-ellipsis">{people[i].name.split(" ")[0]}</span>
            </Link>
          ))}
        </div>
      )}
      <div className="row dm-subhead">
        <h2>{match ? "Results" : choosing ? "People" : "Messages"}</h2>
        {!choosing && (
          <button aria-pressed={unread} onClick={() => setUnread(!unread)}>
            {unread ? "Show all" : "Unread"}
          </button>
        )}
      </div>
      {results.map((i) => {
        const latest = last(i);
        const draft = thread(i).draft?.trim();
        return (
          <Link
            href={"/messages/" + i}
            key={i}
            className={`row dm-person${isNew(i) && !choosing ? " dm-new" : ""}`}
            onNavigate={() => open(i)}
          >
            <Avatar user={i} size={58} />
            <div className="dm-info">
              <p className="dm-ellipsis">{people[i].name}</p>
              <div className="row dm-preview">
                <span className="dm-ellipsis">
                  {choosing ? (
                    `@${people[i].id}`
                  ) : draft ? (
                    <>
                      <span className="dm-draft">Draft: </span>
                      {draft}
                    </>
                  ) : photoLast(i) ? (
                    "You sent a photo"
                  ) : latest ? (
                    `You: ${latest.text}`
                  ) : (
                    story(i).lines[2]
                  )}
                </span>
                {!choosing && !draft && !photoLast(i) && (
                  <span className="dm-time">· {latest ? clock(latest.time) : story(i).age}</span>
                )}
              </div>
            </div>
            {!choosing && isNew(i) && <span className="dm-dot" aria-label="Unread" />}
          </Link>
        );
      })}
      {!results.length && (
        <p className="dm-empty">{match ? "No matching conversations" : "You’re all caught up"}</p>
      )}
    </section>
  );
}
