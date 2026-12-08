import 'package:material_ui/material_ui.dart';

import '../../../core/network/auth_repository.dart';
import '../data/notification_repository.dart';
import '../models/app_notification.dart';

class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({
    super.key,
    required this.repository,
    this.destination,
    this.canOpen,
  });

  final NotificationRepository repository;
  final bool Function(AppNotification)? canOpen;
  final Future<void> Function(BuildContext, AppNotification)? destination;

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  List<AppNotification> _items = [];
  bool _loading = true;
  bool _updating = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final items = await widget.repository.fetch();
      if (mounted) setState(() => _items = items);
    } on AuthException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _read(
    List<AppNotification> items, {
    AppNotification? open,
  }) async {
    if (_updating || _loading) return;
    setState(() => _updating = true);
    try {
      for (final item in items.where((item) => !item.read)) {
        await widget.repository.markRead(item.id);
        if (!mounted) return;
        setState(() => item.read = true);
      }
      if (open != null && widget.canOpen?.call(open) == true && mounted) {
        await widget.destination?.call(context, open);
      }
    } on AuthException catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(error.message)));
      }
    } finally {
      if (mounted) setState(() => _updating = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final unread = _items.where((item) => !item.read).length;
    return Scaffold(
      appBar: AppBar(
        title: Text(unread == 0 ? 'Notifications' : 'Notifications ($unread)'),
        actions: [
          IconButton(
            tooltip: 'Actualiser',
            icon: const Icon(Icons.refresh),
            onPressed: _loading || _updating ? null : _load,
          ),
          if (unread > 0)
            IconButton(
              tooltip: 'Tout marquer comme lu',
              icon: const Icon(Icons.done_all),
              onPressed: _loading || _updating ? null : () => _read(_items),
            ),
        ],
      ),
      body: SafeArea(
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : RefreshIndicator(
                onRefresh: () async {
                  if (!_updating && !_loading) await _load();
                },
                child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.all(16),
                  children: [
                    if (_updating) const LinearProgressIndicator(),
                    if (_error case final message?)
                      Column(
                        children: [
                          Text(message),
                          TextButton(
                            onPressed: _load,
                            child: const Text('Réessayer'),
                          ),
                        ],
                      )
                    else if (_items.isEmpty)
                      const Center(child: Text('Aucune notification.'))
                    else
                      for (final item in _items)
                        Card(
                          child: ListTile(
                            enabled: !_updating,
                            onTap: () => _read([item], open: item),
                            leading: Icon(
                              item.read
                                  ? Icons.notifications_none
                                  : Icons.notifications_active_outlined,
                            ),
                            title: Text(
                              item.title,
                              style: TextStyle(
                                fontWeight: item.read
                                    ? FontWeight.normal
                                    : FontWeight.bold,
                              ),
                            ),
                            subtitle: Text(
                              [
                                item.body,
                                if (item.createdAt case final date?)
                                  MaterialLocalizations.of(context)
                                      .formatMediumDate(date.toLocal()),
                              ].where((text) => text.isNotEmpty).join('\n'),
                            ),
                            trailing: widget.canOpen?.call(item) == true
                                ? const Icon(Icons.chevron_right)
                                : null,
                          ),
                        ),
                  ],
                ),
              ),
      ),
    );
  }
}
