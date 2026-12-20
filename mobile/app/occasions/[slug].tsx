import { useEffect, useMemo, useRef, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type ViewProps,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { api, BASE, naira, type BoxView, type WhenOption } from "@/lib/api";
import { me as stored } from "@/lib/store";
import { F, T } from "@/lib/theme";
import { Display } from "@/components/ui";
import Thumb from "@/components/Thumb";

/**
 * One occasion and the boxes packed for it.
 *
 * Everything on this screen was worked out by the shop: what is in each box,
 * what it costs off today's menu, and every car it could ride. The phone only
 * lets somebody point at one, so an app a version behind cannot quote last
 * week's prices.
 */
export default function OccasionScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const router = useRouter();
  const scroller = useRef<ScrollView>(null);
  /**
   * Where the form starts, and whether we owe it a scroll.
   *
   * Picking a box used to scroll to a flat 240 pixels, which was the right
   * answer for exactly one box on exactly one phone. These cards list
   * everything in them, so the first one can run six hundred pixels on its
   * own and the third one starts past two thousand. A fixed number left you
   * somewhere in the middle of the packing list, and picking a box read as
   * nothing having happened.
   *
   * So the form says where it is when it lays out, and we go there.
   */
  const formTop = useRef(0);
  const owedScroll = useRef(false);

  /** Go to the form, once, whenever we know where it is. */
  const toTheForm = () => {
    if (!owedScroll.current || formTop.current <= 0) return;
    owedScroll.current = false;
    scroller.current?.scrollTo({ y: Math.max(0, formTop.current - 12), animated: true });
  };

  const [data, setData] = useState<Awaited<ReturnType<typeof api.occasion>> | null>(null);
  const [error, setError] = useState("");

  const [picked, setPicked] = useState("");
  const [swaps, setSwaps] = useState<Record<string, number>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [going, setGoing] = useState("");
  const [day, setDay] = useState("");

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [hostel, setHostel] = useState("");
  const [pays, setPays] = useState<"transfer" | "card">("transfer");
  const [note, setNote] = useState("");
  const [heard, setHeard] = useState("");
  const [giftName, setGiftName] = useState("");
  const [giftPhone, setGiftPhone] = useState("");
  const [gifting, setGifting] = useState(false);
  const [busy, setBusy] = useState(false);
  // A collection is asked for on a day rather than put on a run: "car" is
  // one of the trips the shop is driving, "day" is a date they picked, and
  // "any" is them saying any day suits and we agree it with them.
  const [mode, setMode] = useState<"car" | "day" | "any">("car");
  const [wantedOn, setWantedOn] = useState("");
  const [again, setAgain] = useState(false);
  const [howOften, setHowOften] = useState("monthly");
  /** "Last Saturday of the month". Optional, and it decides no price. */
  const [whenSuits, setWhenSuits] = useState("");
  const [money, setMoney] = useState("");
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (!slug) return;
    api
      .occasion(String(slug))
      .then((one) => {
        setData(one);
        setGoing(one.when[0]?.key ?? "");
        setDay(one.when[0]?.date ?? "");
        // A thing with a whistle picks a real car, because a whistle does
        // not wait. Everything else picks a date.
        if (one.day && !one.day.timed) {
          setMode("day");
          setWantedOn(one.day.soonest);
        }
      })
      .catch((why) => setError(why instanceof Error ? why.message : "Could not load that."));
  }, [slug]);

  // Their own details, so nobody types their block twice.
  useEffect(() => {
    void stored.read().then((who) => {
      setName(who.name);
      setPhone(who.phone);
      setHostel(who.hostel);
    });
  }, []);

  const box = data?.boxes.find((one) => one.id === picked) ?? null;

  // One entry per day that has anything going, each carrying its own cars.
  // A fortnight laid out flat is thirty rows and a thumb that never reaches
  // the bottom, and every row but two is about a day nobody wanted.
  const days = useMemo(() => {
    const byDate = new Map<string, WhenOption[]>();
    for (const one of data?.when ?? []) {
      byDate.set(one.date, [...(byDate.get(one.date) ?? []), one]);
    }
    return [...byDate.entries()].map(([date, options]) => ({ date, options }));
  }, [data]);

  if (error !== "") {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <Text style={{ color: T.muted, textAlign: "center" }}>{error}</Text>
      </View>
    );
  }

  if (!data) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator color={T.brand} />
      </View>
    );
  }

  const car = data.when.find((one) => one.key === going) ?? null;
  const moved = (one: BoxView) =>
    one.lines.reduce((sum, line) => {
      const pick = swaps[line.id];
      return sum + (pick !== undefined && pick >= 0 ? line.swaps[pick]?.delta ?? 0 : 0);
    }, 0);
  const soonest = data.day?.soonest ?? "";

  // Three weeks of days, as chips. Worked out from the dates the server
  // sent rather than from the phone's clock, which is anybody's guess.
  const pickable: string[] = (() => {
    if (!data.day) return [];
    const out: string[] = [];
    const at = new Date(`${data.day.soonest}T12:00:00Z`);
    // Start two days before the standard day, which is today: somebody who
    // wants it tonight can still ask, and the chip says it is a rush.
    at.setUTCDate(at.getUTCDate() - 2);
    while (out.length < 22) {
      const said = at.toISOString().slice(0, 10);
      if (said > data.day.latest) break;
      out.push(said);
      at.setUTCDate(at.getUTCDate() + 1);
    }
    return out;
  })();
  // Sooner than the shop can find it, buy it and pack it, so it costs what a
  // car of its own costs. Worked out off dates the server sent.
  const rush = mode === "day" && wantedOn !== "" && soonest !== "" && wantedOn < soonest;
  const priceOf = (one: BoxView) => {
    const fee = one.packaged
      ? 0
      : mode === "car" ? (car && !car.onARun ? one.carFee : one.runFee) : rush ? one.carFee : one.runFee;
    return one.food + fee + (one === box ? moved(one) : 0);
  };

  const place = async () => {
    if (!box) return;
    if (mode === "car" && going === "") return;
    if (mode === "day" && wantedOn === "") return;
    setProblem("");
    setBusy(true);
    try {
      const result = await api.orderBox({
        occasion: data.occasion.slug,
        box: box.id,
        when: mode === "car" ? going : mode === "any" ? "anytime" : `day:${wantedOn}`,
        swaps,
        name,
        phone,
        hostel,
        paymentMethod: pays,
        payCurrency: pays === "card" && data?.cardOn !== false ? money : "",
        repeat: again ? howOften : "",
        repeatNote: again ? whenSuits.trim() : "",
        customerNote: note,
        heardFrom: heard,
        giftName: gifting ? giftName : "",
        giftPhone: gifting ? giftPhone : "",
      });
      await stored.save({ name, phone, hostel, token: result.token ?? undefined });
      router.replace(`/order/${result.orderId}` as never);
    } catch (why) {
      setProblem(why instanceof Error ? why.message : "Could not place that.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView
      ref={scroller}
      style={{ flex: 1, backgroundColor: T.shell }}
      contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 60 }}
    >
      <View>
        <Display size={34}>{data.occasion.name}</Display>
        {data.occasion.blurb !== "" && (
          <Text style={{ marginTop: 4, color: T.muted }}>{data.occasion.blurb}</Text>
        )}
      </View>

      {/* The same line the website puts here, for the same reason: the
          student is holding the phone and the parent has the money, and a
          care package is not something anybody buys out of their own pocket
          money. Asking them to forward a sentence is a thing they will do;
          asking them for ₦24,000 is not.

          Collections only. An occasion is girls night and the football, and
          "ask your mum for the all-nighter" is not a message anybody sends.

          The link goes to the website rather than into the app, because the
          person opening it does not have the app and never will. */}
      {data.occasion.kind === "collection" && data.boxes.length > 0 && (
        <Pressable
          onPress={() => {
            const said =
              `Mum, there is a service that delivers food and foodstuff to ` +
              `the hostels here at school.\n\nPlease can you get me one of ` +
              `these?\n${data.occasion.name}\n\nThey bring it to my hostel ` +
              `and send you a photo when it is handed over. They have been ` +
              `on the PAU campus since 2018.\n\n` +
              `${BASE}/collections/${slug}?utm_source=whatsapp`;
            Linking.openURL(`https://wa.me/?text=${encodeURIComponent(said)}`).catch(
              () => {}
            );
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: "rgba(255,90,31,0.25)",
            backgroundColor: T.tint,
            paddingHorizontal: 16,
            paddingVertical: 12,
          }}
        >
          <Text style={{ flex: 1, color: T.ink, lineHeight: 20 }}>
            <Text style={{ fontFamily: F.bodyBold, color: T.brandDark }}>
              Not paying for it yourself?
            </Text>{" "}
            We will write the message for your mum or dad.
          </Text>
          <Text style={{ fontFamily: F.bodyBold, color: T.brandDark }}>Ask</Text>
        </Pressable>
      )}

      {data.when.length === 0 && (data.day?.timed ?? true) && (
        <Card>
          <Text style={{ fontFamily: F.bodyBold, color: T.ink }}>
            Nothing can get there in time any more.
          </Text>
          <Text style={{ color: T.muted, marginTop: 4 }}>
            Everything on the menu is still going out though.
          </Text>
        </Card>
      )}

      {data.boxes.map((one) => (
        <Pressable
          key={one.id}
          onPress={() => {
            const next = one.id === picked ? "" : one.id;
            setPicked(next);
            // Picking a box moves you to what is in it, because the next
            // thing to do is below the fold on every phone and hunting for
            // it reads as nothing having happened.
            if (next !== "") {
              owedScroll.current = true;
              // Whichever comes first wins and the flag stops the other: the
              // form laying out for the first time, or, where it is already
              // on screen because they swapped one box for another, this.
              setTimeout(toTheForm, 80);
            }
          }}
          style={{
            backgroundColor: one.id === picked ? T.tint : T.paper,
            borderRadius: T.radius,
            borderWidth: 2,
            borderColor: one.id === picked ? T.brand : T.line,
            padding: 16,
          }}
        >
          {/*
              The photograph, which is most of why anybody picks one hamper
              over another.
              
              The card listed the name, the price and the contents and left
              the picture out entirely, so a shelf that looks finished on the
              website was a wall of text here. Only a real photograph: a
              drawn fallback on a hamper is a promise nobody can check, and
              the shelf reads better with none than with a coloured square
              pretending to be one.
          */}
          {one.imageUrl !== "" && (
            <View
              style={{
                borderRadius: T.radius,
                overflow: "hidden",
                borderWidth: 2,
                borderColor: T.line,
                marginBottom: 12,
              }}
            >
              <Thumb src={one.imageUrl} name={one.name} ratio={4 / 3} />
            </View>
          )}

          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
            <Text style={{ fontSize: 17, fontFamily: F.bodyBold, color: T.ink, flex: 1 }}>
              {one.name}
            </Text>
            <Display size={24}>
              {naira(priceOf(one))}
              {one.packaged ? " + delivery fee" : ""}
            </Display>
          </View>
          {one.serves !== "" && <Text style={{ color: T.muted }}>{one.serves}</Text>}
          {/* A list, not a paragraph. Twenty things separated by dots is
              something nobody reads to find out whether the milk is in it. */}
          <View style={{ marginTop: 6, gap: 2 }}>
            {one.lines.map((l) => (
              <Text key={l.id} style={{ color: T.ink, opacity: 0.75 }}>
                {"\u2022  "}
                {l.qty > 1 && (
                  <Text style={{ fontFamily: F.bodyBold }}>{l.qty} × </Text>
                )}
                {l.name}
              </Text>
            ))}
          </View>
          {/* Said on the card rather than left for whoever scrolls far
              enough to find the box that asks. A packed box reads as fixed,
              so the person who wanted it without the nuts closes the page
              instead of asking. */}
          <View style={{ flexDirection: "row", marginTop: 8 }}>
            <Text
              style={{
                backgroundColor: "rgba(20,17,15,0.06)",
                color: "rgba(20,17,15,0.7)",
                fontSize: 11,
                fontFamily: F.bodyBold,
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 999,
                overflow: "hidden",
              }}
            >
              Fully customisable
            </Text>
          </View>
          <Text style={{ color: T.brand, fontFamily: F.bodyBold, marginTop: 4 }}>
            Delivery included
          </Text>
        </Pressable>
      ))}

      {box && (data.when.length > 0 || !(data.day?.timed ?? true)) && (
        <>
          {/* The first card of the form says where the form begins, in the
              scroll view's own coordinates, so picking a box lands on it
              rather than near it. */}
          <Card
            onLayout={(event) => {
              formTop.current = event.nativeEvent.layout.y;
              toTheForm();
            }}
          >
            <Heading>What is in it</Heading>
            {box.lines.map((line) => {
              const pick = swaps[line.id];
              const chosen = pick !== undefined && pick >= 0 ? line.swaps[pick] : null;
              const shown = chosen ?? line;

              return (
                <View key={line.id} style={{ marginTop: 10 }}>
                  <Text style={{ fontFamily: F.bodyBold, color: T.ink }}>
                    {line.qty > 1 && `${line.qty} × `}
                    {shown.name}
                    {shown.choices.length > 0 && (
                      <Text style={{ fontFamily: F.bodyBold }}> · {shown.choices.join(", ")}</Text>
                    )}
                  </Text>
                  <Text style={{ color: T.muted, fontSize: 13 }}>{shown.restaurant}</Text>

                  {line.swaps.length > 0 && (
                    <>
                      <Pressable
                        onPress={() => setOpen((was) => ({ ...was, [line.id]: !was[line.id] }))}
                      >
                        <Text style={{ color: T.brand, fontFamily: F.bodySemi, marginTop: 4 }}>
                          {open[line.id] ? "Close" : "Swap"}
                        </Text>
                      </Pressable>

                      {open[line.id] &&
                        [
                          {
                            name: line.name,
                            restaurant: line.restaurant,
                            choices: line.choices,
                            delta: 0,
                          },
                          ...line.swaps,
                        ].map((option, index) => (
                          <Pressable
                            key={`${line.id}-${index}`}
                            onPress={() => setSwaps((was) => ({ ...was, [line.id]: index - 1 }))}
                            style={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              gap: 12,
                              paddingVertical: 8,
                              paddingHorizontal: 10,
                              borderRadius: 12,
                              marginTop: 4,
                              backgroundColor:
                                (swaps[line.id] ?? -1) === index - 1 ? T.tint : "rgba(0,0,0,0.03)",
                            }}
                          >
                            <View style={{ flex: 1 }}>
                              <Text style={{ color: T.ink }}>
                                {option.name}
                                {/* The choice, where it is often the only
                                    thing telling two rows apart. */}
                                {option.choices.length > 0 && (
                                  <Text style={{ fontFamily: F.bodyBold }}>
                                    {" "}· {option.choices.join(", ")}
                                  </Text>
                                )}
                              </Text>
                              <Text style={{ color: T.muted, fontSize: 12 }}>
                                {option.restaurant}
                              </Text>
                            </View>
                            <Text style={{ color: T.muted, fontFamily: F.bodySemi }}>
                              {option.delta === 0
                                ? index === 0
                                  ? "as packed"
                                  : "same price"
                                : option.delta > 0
                                  ? `+${naira(option.delta)}`
                                  : `−${naira(-option.delta)}`}
                            </Text>
                          </Pressable>
                        ))}
                    </>
                  )}
                </View>
              );
            })}
          </Card>

          <Card>
            <Heading>When do you want it?</Heading>

            {/* Two models, only ever one on screen. A match needs one of the
                cars the shop is driving before the whistle. A care package
                needs a date, because it is found, bought and packed first. */}
            {(data.day?.timed ?? true) ? (
              <>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8 }}>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    {days.map((one) => (
                      <Pressable
                        key={one.date}
                        onPress={() => {
                          setDay(one.date);
                          setGoing(one.options[0]?.key ?? "");
                        }}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: one.date === day ? T.brand : T.line,
                          backgroundColor: one.date === day ? T.tint : T.paper,
                        }}
                      >
                        <Text style={{ fontFamily: F.bodyBold, color: T.ink }}>{weekday(one.date)}</Text>
                        <Text style={{ color: T.muted, fontSize: 12 }}>{short(one.date)}</Text>
                      </Pressable>
                    ))}
                  </View>
                </ScrollView>

                {(days.find((one) => one.date === day)?.options ?? []).map((one) => (
                  <Pressable
                    key={one.key}
                    onPress={() => setGoing(one.key)}
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      gap: 12,
                      padding: 12,
                      borderRadius: 12,
                      borderWidth: 1,
                      marginTop: 8,
                      borderColor: one.key === going ? T.brand : T.line,
                      backgroundColor: one.key === going ? T.tint : T.paper,
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontFamily: F.bodyBold, color: T.ink }}>{one.window}</Text>
                      <Text style={{ color: T.muted, fontSize: 13 }}>
                        {one.onARun ? "On the next delivery" : "A car of its own"}
                      </Text>
                    </View>
                    <Text style={{ fontFamily: F.bodyBold, color: T.ink }}>
                      {naira(box.food + (box.packaged ? 0 : one.onARun ? box.runFee : box.carFee) + moved(box))}
                    </Text>
                  </Pressable>
                ))}

                <Text style={{ color: T.muted, fontSize: 12, marginTop: 8 }}>{data.note}</Text>
              </>
            ) : (
              <>
                {/* Days as chips rather than a date field: nobody enjoys a
                    date picker on a phone, and three weeks of days is a
                    swipe. */}
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8 }}>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    {pickable.map((date) => (
                      <Pressable
                        key={date}
                        onPress={() => {
                          setMode("day");
                          setWantedOn(date);
                        }}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: mode === "day" && wantedOn === date ? T.brand : T.line,
                          backgroundColor: mode === "day" && wantedOn === date ? T.tint : T.paper,
                        }}
                      >
                        <Text style={{ fontFamily: F.bodyBold, color: T.ink }}>{weekday(date)}</Text>
                        <Text style={{ color: T.muted, fontSize: 12 }}>{short(date)}</Text>
                        {soonest !== "" && date < soonest && (
                          <Text style={{ color: T.brand, fontSize: 11, fontFamily: F.bodyBold }}>
                            rush
                          </Text>
                        )}
                      </Pressable>
                    ))}
                  </View>
                </ScrollView>

                <Pressable
                  onPress={() => setMode(mode === "any" ? "day" : "any")}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    borderWidth: 1,
                    marginTop: 10,
                    borderColor: mode === "any" ? T.brand : T.line,
                    backgroundColor: mode === "any" ? T.tint : T.paper,
                  }}
                >
                  <Text style={{ fontFamily: F.bodyBold, color: T.ink }}>
                    Any day is fine, tell me
                  </Text>
                </Pressable>

                <Text style={{ color: T.ink, marginTop: 10 }}>
                  <Text style={{ fontFamily: F.bodyBold }}>{naira(priceOf(box))}</Text>
                  <Text style={{ color: T.muted }}>
                    {box.packaged
                      ? " + delivery fee. We confirm the delivery fee once we check with our delivery riders."
                      : mode === "any"
                        ? " delivery in it. We message you to agree the day."
                        : rush
                          ? " delivery in it, at the rush price."
                          : " delivery in it."}
                  </Text>
                </Text>
              </>
            )}
          </Card>

          {/* One tap, and what it needs only appears once it is on.

              Off a seasonal shelf altogether: nobody wants a Christmas
              hamper again every month, and a question with one sensible
              answer is a question not worth asking. */}
          {!data.occasion.seasonal && (
          <Card>
            <Pressable
              onPress={() => setAgain(!again)}
              style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
            >
              <View
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 6,
                  borderWidth: 2,
                  borderColor: again ? T.brand : T.line,
                  backgroundColor: again ? T.brand : "transparent",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {again && <Ionicons name="checkmark" size={15} color="#fff" />}
              </View>
              <Text style={{ fontFamily: F.bodyBold, color: T.ink, flex: 1 }}>
                Send this again, every so often
              </Text>
            </Pressable>

            {again && (
              <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
                {(
                  [
                    ["weekly", "Every week"],
                    ["fortnightly", "Every 2 weeks"],
                    ["monthly", "Every month"],
                  ] as const
                ).map(([value, label]) => (
                  <Pressable
                    key={value}
                    onPress={() => setHowOften(value)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: howOften === value ? T.brand : T.line,
                      backgroundColor: howOften === value ? T.tint : T.paper,
                    }}
                  >
                    <Text style={{ color: T.ink, fontFamily: F.bodySemi }}>{label}</Text>
                  </Pressable>
                ))}
              </View>
            )}

            {again && (
              <>
                {/* The website asks this and the app did not, so somebody
                    who wanted it on the last Saturday of the month had
                    nowhere to say so. The placeholder is the answer most
                    people mean. */}
                <Field
                  label="When suits (optional)"
                  value={whenSuits}
                  onChange={setWhenSuits}
                  placeholder="Last Saturday of the month"
                />
                <Text style={{ color: T.muted, fontSize: 12, marginTop: 8 }}>
                  Nothing charges itself. We message you each time to pay.
                </Text>
              </>
            )}
          </Card>
          )}

          <Card>
            <Heading>Where it goes</Heading>
            <Field label="Your name" value={name} onChange={setName} />
            <Field label="Your number" value={phone} onChange={setPhone} keyboard="phone-pad" />
            {/* A hamper is carried rather than driven hot, so it can go to a
                house in Awoyaya as easily as to a block. The field has
                always taken either; only the label said otherwise, which
                is enough to stop somebody who is not a student. */}
            <Field
              label={
                data.occasion.seasonal
                  ? "Where it goes: a block at PAU, or an address in Lagos"
                  : "Which block it goes to"
              }
              value={hostel}
              onChange={setHostel}
            />

            <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
              {(
                [
                  ["transfer", "Bank transfer"],
                  ["card", "Card"],
                ] as const
              )
                .filter(([value]) => data?.cardOn !== false || value !== "card")
                .map(([value, label]) => (
                <Pressable
                  key={value}
                  onPress={() => setPays(value)}
                  style={{
                    flex: 1,
                    padding: 12,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: pays === value ? T.brand : T.line,
                    backgroundColor: pays === value ? T.tint : T.paper,
                  }}
                >
                  <Text style={{ fontFamily: F.bodyBold, color: T.ink }}>{label}</Text>
                </Pressable>
              ))}
            </View>

            {/* Filling it in is what makes it a gift. There is no switch to
                forget, and half of one is refused with a sentence rather
                than quietly becoming an ordinary order. */}
            <Pressable onPress={() => setGifting((was) => !was)} style={{ marginTop: 12 }}>
              <Text style={{ color: T.brand, fontFamily: F.bodyBold }}>
                {gifting ? "Not a gift after all" : "It is a gift for somebody else"}
              </Text>
            </Pressable>

            {gifting && (
              <>
                <Text style={{ color: T.muted, fontSize: 12, marginTop: 4 }}>
                  Fill these in and it goes to them instead. You pay, and we deal
                  with you about the money. The block above is theirs.
                </Text>
                <Field label="Their name" value={giftName} onChange={setGiftName} />
                <Field
                  label="Their number"
                  value={giftPhone}
                  onChange={setGiftPhone}
                  keyboard="phone-pad"
                />
              </>
            )}

            {/* The box says what is in it, not which one. Everything below
                that level is where somebody's own birthday lives. */}
            <Text style={{ color: T.muted, fontSize: 12, marginTop: 12 }}>
              A flavour, a size, a colour, something written on it.
            </Text>
            <Field
              label="Want it changed?"
              value={note}
              onChange={setNote}
              // This box's own suggestion first. "Write Congratulations Ada
              // on it" is good advice on the box with a cake in it and
              // nonsense on the one holding cupcakes, which nobody can write
              // on.
              placeholder={
                box.customHint || data.occasion.hint || "Say what you would like different"
              }
            />
            {/* A message on the card and a change to the box are two
                different things. "Anything you write here can change the
                price" makes the first sound like the second, and somebody
                writing "Congratulations Ada" should not be left wondering
                what those three words will cost. */}
            <Text style={{ color: T.muted, fontSize: 12 }}>
              A message on the card is free. Changing what is in the box, a
              different flavour, a bigger size, an extra thing, can cost more.
              Nothing is charged now: we work it out, message you on WhatsApp,
              and your order page updates before you pay.
            </Text>

            {/* A mother in London cannot make a Nigerian transfer, and a
                care package is exactly what she is buying. */}
            {pays === "card" && (data.monies ?? []).length > 0 && (
              <>
                <Text style={{ color: T.muted, fontSize: 12, marginTop: 12 }}>
                  Is somebody abroad paying? We send a card link in their money.
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
                  {[{ code: "", label: "No, naira" }, ...(data.monies ?? [])].map((one) => (
                    <Pressable
                      key={one.code || "naira"}
                      onPress={() => setMoney(one.code)}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: money === one.code ? T.brand : T.line,
                        backgroundColor: money === one.code ? T.tint : T.paper,
                      }}
                    >
                      <Text style={{ color: T.ink, fontFamily: F.bodySemi }}>{one.label}</Text>
                      {/* What the link will actually say. A chip reading
                          "Pounds" and nothing else leaves a mother in London
                          with no idea what she is about to be asked for. */}
                      {"rate" in one && one.rate > 0 && (
                        <Text style={{ color: T.muted, fontSize: 12 }}>
                          about {one.symbol}
                          {(Math.ceil((priceOf(box) / one.rate) * 10) / 10).toFixed(2)}
                        </Text>
                      )}
                    </Pressable>
                  ))}
                </View>
              </>
            )}

            {data.promoters.length > 0 && (
              <>
                <Text style={{ color: T.muted, fontSize: 12, marginTop: 12 }}>
                  Where did you hear about us?
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <View style={{ flexDirection: "row", gap: 8, marginTop: 6 }}>
                    {[{ code: "", name: "Nowhere in particular" }, ...data.promoters].map(
                      (one) => (
                        <Pressable
                          key={one.code || "none"}
                          onPress={() => setHeard(one.code)}
                          style={{
                            paddingHorizontal: 12,
                            paddingVertical: 8,
                            borderRadius: 999,
                            borderWidth: 1,
                            borderColor: heard === one.code ? T.brand : T.line,
                            backgroundColor: heard === one.code ? T.tint : T.paper,
                          }}
                        >
                          <Text style={{ color: T.ink }}>{one.name}</Text>
                        </Pressable>
                      )
                    )}
                  </View>
                </ScrollView>
              </>
            )}
          </Card>

          {problem !== "" && (
            <Text style={{ color: "#b42318", fontFamily: F.bodyBold }}>{problem}</Text>
          )}

          <Pressable
            onPress={place}
            disabled={busy || going === ""}
            style={{
              backgroundColor: busy ? T.muted : T.brand,
              borderRadius: 999,
              paddingVertical: 16,
              alignItems: "center",
            }}
          >
            <Text style={{ color: "#fff", fontFamily: F.bodyBold, fontSize: 16 }}>
              {busy ? "Placing…" : box.packaged ? "Order this hamper" : `Order this box · ${naira(priceOf(box))}`}
            </Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
}

const Card = ({
  children,
  onLayout,
}: {
  children: React.ReactNode;
  /** Only the first card of the form uses this, to say where it starts. */
  onLayout?: ViewProps["onLayout"];
}) => (
  <View
    onLayout={onLayout}
    style={{
      backgroundColor: T.paper,
      // The 2px Ink rule every card in the app is drawn with. This page
      // was written before the redesign and kept the borderless box.
      borderWidth: 2,
      borderColor: T.ink,
      borderRadius: T.radius,
      padding: 16,
    }}
  >
    {children}
  </View>
);

const Heading = ({ children }: { children: React.ReactNode }) => (
  <Display size={22}>{children}</Display>
);

function Field({
  label,
  value,
  onChange,
  keyboard,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  keyboard?: "phone-pad";
  placeholder?: string;
}) {
  return (
    <View style={{ marginTop: 10 }}>
      <Text style={{ color: T.muted, fontSize: 12, fontFamily: F.bodySemi }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        keyboardType={keyboard}
        placeholder={placeholder}
        placeholderTextColor={T.muted}
        style={{
          borderWidth: 1,
          borderColor: T.line,
          borderRadius: 12,
          paddingHorizontal: 12,
          paddingVertical: 12,
          marginTop: 4,
          color: T.ink,
        }}
      />
    </View>
  );
}

const weekday = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "short" });
const short = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short" });
