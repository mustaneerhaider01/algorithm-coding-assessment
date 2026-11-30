"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Ticket } from "@/db/schema";
import { api, fetcher, type Customers, type Json } from "@/lib/api";

/** Simulates a customer writing in: pick the (authenticated) customer and their message. */
export function NewTicketDialog() {
  const router = useRouter();
  const { data } = useSWR<Customers>("/api/customers", fetcher);
  const [open, setOpen] = useState(false);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const customers = data?.customers ?? [];
  const items = customers.map((c) => ({ value: String(c.id), label: `${c.name} (#${c.id})` }));

  async function submit() {
    if (!customerId || !message.trim()) return;
    setSubmitting(true);
    try {
      const { ticket } = await api<{ ticket: Json<Ticket> }>("/api/tickets", {
        method: "POST",
        body: { customerId: Number(customerId), message },
      });
      setOpen(false);
      setMessage("");
      router.push(`/tickets/${ticket.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the request");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>New request</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New customer request</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label>Customer</Label>
            <Select items={items} value={customerId} onValueChange={(v) => setCustomerId(v)}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Select a customer" />
              </SelectTrigger>
              <SelectContent>
                {items.map((i) => (
                  <SelectItem key={i.value} value={i.value}>
                    {i.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="message">Message</Label>
            <Textarea
              id="message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="I want a refund for order 1043."
              rows={4}
            />
          </div>
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={submitting || !customerId || !message.trim()}>
            {submitting ? "Submitting…" : "Submit and run agent"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
