import 'package:material_ui/material_ui.dart';

import '../../../core/network/auth_repository.dart';
import '../../bookings/data/reservation_repository.dart';
import '../../bookings/screens/booking_detail_screen.dart';
import '../data/notification_repository.dart';
import '../models/app_notification.dart';
import '../screens/notifications_screen.dart';

class NotificationButton extends StatefulWidget {
  const NotificationButton({
    super.key,
    required this.authRepository,
    this.color,
    this.destination,
    this.canOpen,
  });

  final AuthRepository authRepository;
  final Color? color;
  final bool Function(AppNotification)? canOpen;
  final Future<void> Function(BuildContext, AppNotification)? destination;

  @override
  State<NotificationButton> createState() => _NotificationButtonState();
}

class _NotificationButtonState extends State<NotificationButton> {
  int _unread = 0;
  bool _opening = false;
  late final _repository = NotificationRepository(widget.authRepository);

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  Future<void> _refresh() async {
    try {
      if (await widget.authRepository.loadSession() == null || !mounted) return;
      final items = await _repository.fetch();
      if (mounted) {
        setState(() => _unread = items.where((item) => !item.read).length);
      }
    } on Exception {
      // The notification page shows connectivity and session errors.
    }
  }

  Future<void> _openStudentBooking(
    BuildContext context,
    AppNotification item,
  ) async {
    final repository = ReservationRepository(
      authRepository: widget.authRepository,
    );
    try {
      final bookings = await repository.fetchMyReservations();
      if (!context.mounted) return;
      for (final booking in bookings) {
        if (booking.id == item.reservationId) {
          await Navigator.of(context).push(
            MaterialPageRoute<void>(
              builder: (_) =>
                  BookingDetailScreen(booking: booking, repository: repository),
            ),
          );
          return;
        }
      }
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Cette réservation n’est plus disponible.'),
        ),
      );
    } on ReservationException catch (error) {
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(error.message)));
      }
    }
  }

  Future<void> _open() async {
    if (_opening) return;
    _opening = true;
    try {
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => NotificationsScreen(
            repository: _repository,
            destination: widget.destination ?? _openStudentBooking,
            canOpen: widget.canOpen ?? (item) => item.reservationId != null,
          ),
        ),
      );
      if (mounted) await _refresh();
    } finally {
      _opening = false;
    }
  }

  @override
  Widget build(BuildContext context) => IconButton(
    tooltip: _unread == 0
        ? 'Notifications'
        : 'Notifications : $_unread non lues',
    onPressed: _open,
    color: widget.color,
    icon: Badge(
      isLabelVisible: _unread > 0,
      label: Text('$_unread'),
      child: const Icon(Icons.notifications_none_rounded),
    ),
  );
}
