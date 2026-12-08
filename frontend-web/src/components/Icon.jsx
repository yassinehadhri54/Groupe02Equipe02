import {
  ArrowDown, ArrowRight, Bell, CalendarCheck, ChartNoAxesColumnIncreasing,
  CircleCheck, CircleX, CreditCard, Croissant, Gift, House, Leaf, LogOut,
  MapPin, Menu, Moon, Package, QrCode, Salad, Sandwich, ShoppingBag,
  Store, Sun, Tag, UserRound, UsersRound, Utensils, X,
} from 'lucide-react'

const icons = {
  home: House, catalog: ShoppingBag, radar: MapPin, bookings: CalendarCheck,
  dashboard: ChartNoAxesColumnIncreasing, points: Leaf, profile: UserRound,
  shop: Store, offers: Tag, pickup: QrCode, users: UsersRound, shops: Store,
  notifications: Bell, menu: Menu, close: X, logout: LogOut, sun: Sun, moon: Moon,
  arrow: ArrowRight, down: ArrowDown, sandwich: Sandwich, meal: Utensils,
  pastry: Croissant, salad: Salad, surprise: Gift, package: Package,
  paid: CreditCard, check: CircleCheck, rejected: CircleX,
}

export default function Icon({ name, size = 20 }) {
  const Glyph = icons[name]
  return Glyph ? <Glyph className="cs-icon" size={size} strokeWidth={1.75} aria-hidden="true" focusable="false" /> : null
}
