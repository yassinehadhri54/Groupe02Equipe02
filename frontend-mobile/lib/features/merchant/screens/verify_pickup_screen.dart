import 'package:material_ui/material_ui.dart';

import '../../../core/network/auth_repository.dart';
import '../data/merchant_api_repository.dart';
import '../widgets/merchant_confirmation.dart';
import '../widgets/pickup_qr_scanner.dart';

typedef PickupScannerBuilder = Widget Function(
  BuildContext context,
  bool enabled,
  ValueChanged<String> onCode,
);

class VerifyPickupScreen extends StatefulWidget {
  const VerifyPickupScreen({
    super.key,
    required this.repository,
    this.onChanged,
    this.scannerBuilder,
  });

  final MerchantApiRepository repository;
  final VoidCallback? onChanged;
  final PickupScannerBuilder? scannerBuilder;

  @override
  State<VerifyPickupScreen> createState() => _VerifyPickupScreenState();
}

class _VerifyPickupScreenState extends State<VerifyPickupScreen> {
  static final _tokenPattern = RegExp(r'^[a-fA-F0-9]{64}$');
  final _form = GlobalKey<FormState>();
  final _token = TextEditingController();
  bool _busy = false;
  bool _loading = false;
  bool _scanPaused = false;
  String? _error;
  String? _reservationId;

  @override
  void dispose() {
    _token.dispose();
    super.dispose();
  }

  void _verifyManual() {
    if (_busy || !_form.currentState!.validate()) return;
    _verify(_token.text.trim());
  }

  void _scan(String rawCode) {
    if (_busy || _scanPaused) return;
    final code = rawCode.trim();
    if (!_tokenPattern.hasMatch(code)) {
      setState(() {
        _scanPaused = true;
        _reservationId = null;
        _error = 'QR Code invalide. Le code CampusSave contient 64 caractères hexadécimaux.';
      });
      return;
    }
    _verify(code);
  }

  void _scanAgain() {
    if (_busy) return;
    _token.clear();
    setState(() {
      _scanPaused = false;
      _error = null;
      _reservationId = null;
    });
  }

  Future<void> _verify(String token) async {
    if (_busy) return;
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _scanPaused = true;
      _loading = true;
      _error = null;
      _reservationId = null;
    });

    try {
      final preview = await widget.repository.previewPickup(token);
      if (!mounted) return;
      setState(() => _loading = false);
      final price = preview['totalPrice'];
      final accepted = await confirmMerchantAction(
        context,
        title: 'Valider le retrait ?',
        message: [
          'Réservation ${preview['reservationId']}',
          if (preview['offerName'] case final String offer
              when offer.isNotEmpty)
            offer,
          if (preview['studentName'] case final String student
              when student.isNotEmpty)
            student,
          if (preview['quantity'] case final num quantity)
            '$quantity portion(s)',
          if (price is num)
            '${price.toStringAsFixed(3)} DT · Payée'
          else
            'Payée',
          if (preview['status'] == 'confirmed') 'Réservation confirmée',
          if (preview['status'] == 'pending')
            'Réservation en attente · retrait autorisé',
          'Confirme uniquement si les portions ont été remises.',
        ].join('\n'),
        actionLabel: 'Confirmer le retrait',
        actionKey: const ValueKey('merchant-confirm-pickup'),
      );
      if (!mounted || accepted != true) return;
      setState(() => _loading = true);
      final reservationId = await widget.repository.verifyPickup(token);
      if (!mounted) return;
      _token.clear();
      widget.onChanged?.call();
      setState(() => _reservationId = reservationId);
    } on AuthException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _loading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: !_busy,
      child: Scaffold(
        appBar: AppBar(title: const Text('Vérifier un retrait')),
        body: SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: Form(
              key: _form,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  widget.scannerBuilder?.call(
                        context,
                        !_busy && !_scanPaused,
                        _scan,
                      ) ??
                      PickupQrScanner(
                        enabled: !_busy && !_scanPaused,
                        onCode: _scan,
                      ),
                  if (_scanPaused && !_busy)
                    TextButton.icon(
                      onPressed: _scanAgain,
                      icon: const Icon(Icons.qr_code_scanner_rounded),
                      label: Text(
                        _reservationId == null
                            ? 'Scanner de nouveau'
                            : 'Scanner une autre réservation',
                      ),
                    ),
                  if (_error case final message?)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Text(
                        message,
                        style: TextStyle(
                          color: Theme.of(context).colorScheme.error,
                        ),
                      ),
                    ),
                  if (_reservationId case final id?)
                    Card(
                      child: ListTile(
                        leading: const Icon(Icons.check_circle_outline),
                        title: const Text('Retrait validé'),
                        subtitle: Text('Réservation $id · Terminée · Payée'),
                      ),
                    ),
                  if (_loading) const LinearProgressIndicator(),
                  const Row(
                    children: [
                      Expanded(child: Divider()),
                      Padding(
                        padding: EdgeInsets.symmetric(horizontal: 12),
                        child: Text('Saisie manuelle'),
                      ),
                      Expanded(child: Divider()),
                    ],
                  ),
                  const SizedBox(height: 8),
                  TextFormField(
                    key: const ValueKey('merchant-pickup-token'),
                    controller: _token,
                    enabled: !_busy,
                    autocorrect: false,
                    enableSuggestions: false,
                    textInputAction: TextInputAction.done,
                    onFieldSubmitted: (_) => _verifyManual(),
                    onChanged: (_) {
                      if (_error == null && _reservationId == null) return;
                      setState(() {
                        _error = null;
                        _reservationId = null;
                      });
                    },
                    decoration: const InputDecoration(
                      labelText: 'Code QR de la réservation',
                      helperText: 'Saisis ou colle le code à 64 caractères.',
                    ),
                    validator: (value) =>
                        _tokenPattern.hasMatch(value?.trim() ?? '')
                        ? null
                        : 'Saisis un code QR valide à 64 caractères.',
                  ),
                  const SizedBox(height: 12),
                  FilledButton(
                    onPressed: _busy ? null : _verifyManual,
                    child: const Text('Vérifier le code'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
