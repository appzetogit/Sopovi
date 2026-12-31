import React, { useState, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  ChefHat, MapPin, Phone, 
  ChevronDown, ChevronUp, Package, 
  Navigation, CheckCircle2, Camera, Loader2, Image as ImageIcon
} from 'lucide-react';
import { ActionSlider } from '@/modules/DeliveryV2/components/ui/ActionSlider';
import { uploadAPI } from '@store/api';
import { toast } from 'sonner';
import { openCamera } from "@store/utils/imageUploadUtils";

/**
 * PickupActionModal - Unified White/Green Theme with Slider Actions.
 * Includes Bill Upload feature prior to pickup.
 */
export const PickupActionModal = ({ 
  order, 
  status, 
  isWithinRange, 
  distanceToTarget,
  eta,
  onReachedPickup, 
  onPickedUp,
  onMinimize
}) => {
  const [showItems, setShowItems] = useState(false);
  const [isUploadingBill, setIsUploadingBill] = useState(false);
  const [billImageUploaded, setBillImageUploaded] = useState(false);
  const [billImageUrl, setBillImageUrl] = useState(null);
  const [pickupCode, setPickupCode] = useState('');
  const [codeAsked, setCodeAsked] = useState(false); // the server asked for it
  const cameraInputRef = useRef(null);

  if (!order) return null;

  const handleBillImageSelect = async (file) => {
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      toast.error('Image size should be less than 5MB');
      return;
    }

    setIsUploadingBill(true);
    try {
      const res = await uploadAPI.uploadMedia(file, { folder: 'delivery/bills' });
      if (res?.data?.success && res?.data?.data) {
        setBillImageUrl(res.data.data.url || res.data.data.secure_url);
        setBillImageUploaded(true);
        // toast.success('Bill image uploaded!');
      } else {
        throw new Error('Upload failed');
      }
    } catch (err) {
      toast.error('Failed to upload bill image');
      setBillImageUploaded(false);
      setBillImageUrl(null);
    } finally {
      setIsUploadingBill(false);
    }
  };

  const handleTakeCameraPhoto = () => {
    openCamera({
      onSelectFile: (file) => handleBillImageSelect(file),
      fileNamePrefix: `bill-${order.orderId || order._id}`
    })
  }

  const handlePickFromGallery = () => {
    cameraInputRef.current?.click()
  }

  const isAtPickup = status === 'REACHED_PICKUP';
  const needsCode = order.pickupOtpRequired === true || codeAsked;
  const readyToPickUp = billImageUploaded && (!needsCode || pickupCode.length === 4);

  const handlePickedUp = async () => {
    try {
      await onPickedUp(billImageUrl, needsCode ? pickupCode : undefined);
    } catch (err) {
      if (String(err?.response?.data?.data?.code || '').startsWith('PICKUP_OTP_')) {
        setCodeAsked(true);
        setPickupCode('');
      }
      throw err;
    }
  };
  const sellerName =
    order.sellerName ||
    order.seller_name ||
    order.seller?.sellerName ||
    order.seller?.name ||
    order.sellerId?.sellerName ||
    order.sellerId?.name ||
    'Seller';
  const sellerAddress =
    order.sellerAddress ||
    order.seller_address ||
    order.seller?.addressLine1 ||
    order.seller?.location?.address ||
    order.sellerId?.addressLine1 ||
    order.sellerId?.location?.address ||
    order.sellerLocation?.address ||
    'Address not available';
  const sellerPhone =
    order.sellerPhone ||
    order.seller_phone ||
    order.seller?.phone ||
    order.sellerId?.phone ||
    '';
  const items = order.items || [];
  const sellerLogo = order.sellerImage || order.seller?.logo || order.seller?.profileImage || 'https://cdn-icons-png.flaticon.com/512/3170/3170733.png';

  return (
    <div className="absolute inset-0 z-[110] flex items-end justify-center">
      {/* Background Dim */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="absolute inset-0 bg-black/40 backdrop-blur-sm -z-10"
      />

      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', damping: 30, stiffness: 300 }}
        className="w-full max-w-lg bg-white rounded-t-[3.5rem] shadow-[0_-25px_80px_rgba(0,0,0,0.5)] flex flex-col max-h-[88vh] overflow-hidden"
      >
        {/* Handle / Minimize */}
        <div className="w-full flex justify-center py-3 bg-white relative z-20">
          <button 
            onClick={onMinimize} 
            className="w-12 h-1.5 bg-gray-200 rounded-full hover:bg-gray-300 transition-colors active:scale-95"
            aria-label="Minimize"
          />
        </div>

        <div className="flex-1 overflow-y-auto no-scrollbar">
          {/* Seller Header */}
          <div className="p-8 pb-6">
            <div className="flex items-start justify-between mb-6 pb-6 border-b border-gray-50">
              <div className="flex gap-4">
                <div className="w-16 h-16 bg-white rounded-[1.5rem] flex items-center justify-center shadow-xl shadow-black/5 overflow-hidden border border-gray-100 ring-4 ring-gray-50">
                  <img src={sellerLogo} alt="Logo" className="w-full h-full object-cover" />
                </div>
                <div>
                  <h3 className="text-gray-950 text-2xl font-black tracking-tight leading-none mb-1.5">{sellerName}</h3>
                  <p className="text-gray-400 text-[10px] font-black uppercase tracking-widest mb-2.5">Order #{order?.shortId || order?.orderId || order?._id?.slice(-6) || 'N/A'}</p>
                  <div className="flex items-center gap-2">
                    {isAtPickup ? (
                      <div className="bg-emerald-50 px-3 py-1 rounded-full border border-emerald-100">
                        <span className="text-emerald-600 text-[10px] font-black uppercase tracking-widest">At Seller √</span>
                      </div>
                    ) : (
                      <div className="bg-orange-50 px-3 py-1 rounded-full border border-orange-100">
                        <span className="text-orange-600 text-[10px] font-black uppercase tracking-widest">
                          {(distanceToTarget / 1000).toFixed(1)} km • {eta || '--'} min
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex gap-2.5">
                {sellerPhone && (
                  <button
                    onClick={() => window.location.href = `tel:${sellerPhone}`}
                    className="w-11 h-11 rounded-2xl bg-emerald-50 flex items-center justify-center text-emerald-600 border border-emerald-100 hover:bg-emerald-100 transition-colors active:scale-90"
                  >
                    <Phone className="w-5 h-5" />
                  </button>
                )}
                <button 
                  onClick={() => window.open(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(sellerAddress)}`, '_blank')}
                  className="w-11 h-11 rounded-2xl bg-gray-950 flex items-center justify-center text-white shadow-xl hover:bg-gray-800 transition-colors active:scale-90"
                >
                  <Navigation className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Content Area */}
            <div className="space-y-8">
              {/* Delivery Instructions */}
              {(() => {
                const deliveryNote = String(order?.deliveryInstructions || order?.note || "").trim()
                if (!deliveryNote) return null
                return (
                <div className="bg-orange-50/50 border border-orange-100 rounded-[2rem] p-5 flex gap-4 items-start relative overflow-hidden group">
                  <div className="absolute top-0 right-0 p-3 opacity-10 group-hover:opacity-20 transition-opacity">
                    <ChefHat className="w-12 h-12 text-orange-500" />
                  </div>
                  <div className="w-10 h-10 rounded-xl bg-orange-100 flex items-center justify-center shrink-0">
                    <ChefHat className="w-5 h-5 text-orange-600" />
                  </div>
                  <div>
                    <p className="text-[10px] font-black text-orange-600 uppercase tracking-[0.2em] mb-1.5">Delivery Instructions</p>
                    <p className="text-sm font-bold text-gray-800 leading-relaxed italic">"{deliveryNote}"</p>
                  </div>
                </div>
                )
              })()}

              {/* Order Items Summary */}
              <div className="space-y-4">
                <button 
                  onClick={() => setShowItems(!showItems)}
                  className="w-full flex items-center justify-between p-5 bg-gray-50/80 rounded-[2rem] border border-gray-100 hover:bg-gray-100 transition-all group"
                >
                  <div className="flex items-center gap-4 text-gray-900">
                    <div className="w-10 h-10 rounded-xl bg-white shadow-sm flex items-center justify-center text-gray-400 group-hover:text-blue-500 transition-colors">
                      <Package className="w-5 h-5" />
                    </div>
                    <div className="text-left">
                      <span className="block text-[11px] font-black uppercase tracking-widest text-gray-400">Order Contents</span>
                      <span className="text-sm font-black tracking-tight">{items.length || 0} Items Reserved</span>
                    </div>
                  </div>
                  {showItems ? <ChevronDown className="w-5 h-5 text-gray-400" /> : <ChevronUp className="w-5 h-5 text-gray-400" />}
                </button>

                <AnimatePresence>
                  {showItems && (
                    <motion.div 
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="overflow-hidden space-y-2 px-2"
                    >
                      {items.map((item, idx) => (
                        <div key={idx} className="flex justify-between items-center p-4 bg-gray-50/30 rounded-2xl border border-gray-50">
                          <span className="text-gray-800 text-sm font-bold uppercase tracking-tight">{item.name || 'Item Name'}</span>
                          <span className="text-emerald-700 font-black bg-emerald-100/50 px-3 py-1 rounded-xl text-xs">x{item.quantity || 1}</span>
                        </div>
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </div>
        </div>

        {/* Action Sliders (Sticky Bottom) */}
        <div className="p-8 pt-0 pb-12 space-y-6 bg-white border-t border-gray-50">
          {!isAtPickup ? (
            <div className="pt-6">
              <p className={`text-center text-[10px] font-black uppercase tracking-[0.2em] mb-4 transition-colors ${
                isWithinRange ? 'text-emerald-600' : 'text-orange-500 animate-pulse'
              }`}>
                {isWithinRange ? 'Ready - Swipe to confirm arrival' : 'Get closer to seller'}
              </p>
              <ActionSlider 
                key="action-reach"
                label="Slide to Reach" 
                successLabel="Reached!"
                disabled={!isWithinRange}
                onConfirm={onReachedPickup}
                color="bg-emerald-600"
              />
            </div>
          ) : (
            <div className="pt-6 space-y-6">
              <div className="flex justify-center items-center gap-4 w-full">
                 {!billImageUploaded && !isUploadingBill && (
                   <>
                      <button
                        onClick={handleTakeCameraPhoto}
                        className="flex-1 flex items-center justify-center gap-3 py-5 rounded-[1.5rem] bg-gray-950 text-white font-black text-[11px] uppercase tracking-widest shadow-2xl active:scale-95 transition-all group"
                      >
                        <Camera className="w-5 h-5 group-hover:scale-110 transition-transform" />
                        <span>Camera</span>
                      </button>
                      <button
                        onClick={handlePickFromGallery}
                        className="flex-1 flex items-center justify-center gap-3 py-5 rounded-[1.5rem] bg-orange-50 text-orange-600 border-2 border-dashed border-orange-200 font-black text-[11px] uppercase tracking-widest active:scale-95 transition-all group"
                      >
                        <ImageIcon className="w-5 h-5 group-hover:scale-110 transition-transform" />
                        <span>Gallery</span>
                      </button>
                   </>
                 )}

                 {isUploadingBill && (
                    <div className="w-full flex items-center justify-center gap-3 py-5 rounded-[1.5rem] bg-gray-50 text-gray-400 border border-gray-100 font-black text-[11px] uppercase tracking-widest">
                       <Loader2 className="w-5 h-5 animate-spin" />
                       <span>Uploading Bill...</span>
                    </div>
                 )}

                 {billImageUploaded && (
                    <div className="w-full flex items-center justify-center gap-3 py-5 rounded-[1.5rem] bg-emerald-50 text-emerald-700 border border-emerald-100 font-black text-[11px] uppercase tracking-widest shadow-inner">
                       <CheckCircle2 className="w-5 h-5" />
                       <span>Bill Verified ✓</span>
                    </div>
                 )}

                 <input
                   ref={cameraInputRef}
                   type="file"
                   accept="image/*"
                   onChange={(e) => handleBillImageSelect(e.target.files[0])}
                   className="hidden"
                 />
              </div>

              {needsCode && (
                <label className="block text-center text-sm font-bold text-gray-900">
                  Pickup code from the store
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={4}
                    value={pickupCode}
                    onChange={(e) => setPickupCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="0000"
                    className="mt-2 w-full rounded-2xl border-2 border-gray-200 py-3 text-center font-mono text-2xl font-black tracking-[0.5em] text-gray-950 placeholder:text-gray-300 focus:border-emerald-600 focus:outline-none"
                  />
                </label>
              )}

              <div>
                <p className={`text-center text-[10px] font-black uppercase tracking-[0.2em] mb-4 ${readyToPickUp ? 'text-emerald-600' : 'text-gray-500'}`}>
                  {readyToPickUp ? "Order Ready - Swipe to pick up" : billImageUploaded ? "Enter the pickup code" : "Capture bill to unlock pickup"}
                </p>
                <ActionSlider 
                  key="action-pickup"
                  label="Slide to Pick Up" 
                  successLabel="Picked Up!"
                  disabled={!readyToPickUp}
                  onConfirm={handlePickedUp}
                  color="bg-orange-500"
                />
              </div>
            </div>
          )}
        </div>
      </motion.div>
    </div>

  );
};

export default PickupActionModal;
